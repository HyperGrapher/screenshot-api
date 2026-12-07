package limits

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
)

// PGStore persists usage through sqlc queries.
type PGStore struct{ Q db.Querier }

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// Load returns the persisted counters for the period.
func (s PGStore) Load(ctx context.Context, userID string, periodStart time.Time) (Usage, error) {
	r, err := s.Q.GetUsage(ctx, db.GetUsageParams{UserID: userID, PeriodStart: ts(periodStart)})
	return Usage{UserID: userID, PeriodStart: periodStart, Renders: int(r.Renders), CacheHits: int(r.CacheHits), Failures: int(r.Failures)}, err
}

// Add upserts increments.
func (s PGStore) Add(ctx context.Context, u Usage) error {
	return s.Q.AddUsage(ctx, db.AddUsageParams{
		UserID: u.UserID, PeriodStart: ts(u.PeriodStart),
		Renders: int32(u.Renders), CacheHits: int32(u.CacheHits), Failures: int32(u.Failures),
	})
}
