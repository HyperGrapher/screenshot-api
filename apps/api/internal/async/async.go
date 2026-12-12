// Package async stores async render jobs (POST/GET /v1/take with async=true).
package async

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
)

// Job statuses.
const (
	Queued    = "queued"
	Running   = "running"
	Succeeded = "succeeded"
	Failed    = "failed"
)

// ErrNotFound means the job does not exist or belongs to another user.
var ErrNotFound = errors.New("job not found")

// Job is one async render.
type Job struct {
	ID         string
	UserID     string
	APIKeyID   string
	Status     string
	Options    map[string]any
	WebhookURL string
	ResultKey  string
	ErrorCode  string
	CreatedAt  time.Time
	FinishedAt time.Time // zero until finished
}

// Store persists jobs.
type Store interface {
	// Create inserts a queued job and returns it with its generated ID.
	Create(ctx context.Context, j Job) (Job, error)
	Update(ctx context.Context, id, status, resultKey, errorCode string) error
	Get(ctx context.Context, id, userID string) (Job, error)
	// Unfinished lists queued/running jobs so they can be resumed after a restart.
	Unfinished(ctx context.Context) ([]Job, error)
	// Scrub replaces a finished job's options with the given minimal subset.
	Scrub(ctx context.Context, id string, keep map[string]any) error
	// FailStale marks jobs left queued/running for over an hour as failed and returns them.
	FailStale(ctx context.Context) ([]Job, error)
}

// PGStore is the Postgres implementation.
type PGStore struct{ Q db.Querier }

func uuidOf(s string) pgtype.UUID {
	var u pgtype.UUID
	_ = u.Scan(s)
	return u
}

// JobFromRow converts the columns of a jobs row.
func JobFromRow(id pgtype.UUID, userID string, key pgtype.UUID, status string, opts []byte,
	result, errCode, hook pgtype.Text, created, finished pgtype.Timestamptz) (Job, error) {
	j := Job{
		ID: id.String(), UserID: userID, Status: status, ResultKey: result.String, ErrorCode: errCode.String,
		WebhookURL: hook.String, CreatedAt: created.Time, FinishedAt: finished.Time,
	}
	if key.Valid {
		j.APIKeyID = key.String()
	}
	if err := json.Unmarshal(opts, &j.Options); err != nil {
		return Job{}, err
	}
	return j, nil
}

// Create implements Store.
func (s PGStore) Create(ctx context.Context, j Job) (Job, error) {
	raw, err := json.Marshal(j.Options)
	if err != nil {
		return Job{}, err
	}
	row, err := s.Q.InsertJob(ctx, db.InsertJobParams{
		UserID: j.UserID, ApiKeyID: uuidOf(j.APIKeyID), Column3: string(raw),
		WebhookUrl: pgtype.Text{String: j.WebhookURL, Valid: j.WebhookURL != ""},
	})
	if err != nil {
		return Job{}, err
	}
	j.ID, j.Status, j.CreatedAt = row.ID.String(), Queued, row.CreatedAt.Time
	return j, nil
}

// Update implements Store.
func (s PGStore) Update(ctx context.Context, id, status, resultKey, errorCode string) error {
	return s.Q.UpdateJob(ctx, db.UpdateJobParams{ID: uuidOf(id), Status: status, Column3: resultKey, Column4: errorCode})
}

// Get implements Store.
func (s PGStore) Get(ctx context.Context, id, userID string) (Job, error) {
	u := uuidOf(id)
	if !u.Valid {
		return Job{}, ErrNotFound
	}
	r, err := s.Q.GetJob(ctx, db.GetJobParams{ID: u, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, ErrNotFound
	}
	if err != nil {
		return Job{}, err
	}
	return JobFromRow(r.ID, r.UserID, r.ApiKeyID, r.Status, r.Options, r.ResultKey, r.ErrorCode, r.WebhookUrl, r.CreatedAt, r.FinishedAt)
}

// Unfinished implements Store.
func (s PGStore) Unfinished(ctx context.Context) ([]Job, error) {
	rows, err := s.Q.ListUnfinishedJobs(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Job, 0, len(rows))
	for _, r := range rows {
		j, err := JobFromRow(r.ID, r.UserID, r.ApiKeyID, r.Status, r.Options, r.ResultKey, r.ErrorCode, r.WebhookUrl, r.CreatedAt, r.FinishedAt)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, nil
}

// Scrub implements Store.
func (s PGStore) Scrub(ctx context.Context, id string, keep map[string]any) error {
	raw, err := json.Marshal(keep)
	if err != nil {
		return err
	}
	return s.Q.ScrubJobOptions(ctx, db.ScrubJobOptionsParams{ID: uuidOf(id), Column2: string(raw)})
}

// FailStale implements Store.
func (s PGStore) FailStale(ctx context.Context) ([]Job, error) {
	rows, err := s.Q.FailStaleJobs(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Job, 0, len(rows))
	for _, r := range rows {
		j, err := JobFromRow(r.ID, r.UserID, r.ApiKeyID, r.Status, r.Options, r.ResultKey, r.ErrorCode, r.WebhookUrl, r.CreatedAt, r.FinishedAt)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, nil
}

var failureMessages = map[string]string{
	"navigation_failed":        "The page could not be loaded.",
	"selector_not_found":       "The selector did not match any element.",
	"blocked_destination":      "The destination is not allowed.",
	"render_timeout":           "The render did not finish in time.",
	"storage_upload_failed":    "The render could not be copied to your storage target.",
	"render_capacity_exceeded": "No render capacity was available in time.",
	"quota_exceeded":           "The monthly render quota was used up before the job started.",
	"invalid_access_key":       "The access key that created the job is no longer valid.",
}

// FailureMessage is the human-readable text for a failed job's error code. The job endpoint and the
// webhook payload both use it, so they say the same thing.
func FailureMessage(code string) string {
	if m := failureMessages[code]; m != "" {
		return m
	}
	return "The render failed."
}
