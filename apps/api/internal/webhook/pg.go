package webhook

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
)

// PGLog stores attempts in webhook_deliveries.
type PGLog struct{ Q db.Querier }

func uuidOf(s string) pgtype.UUID {
	var u pgtype.UUID
	_ = u.Scan(s)
	return u
}

// Record implements Log.
func (l PGLog) Record(ctx context.Context, a Attempt) error {
	p := db.InsertWebhookDeliveryParams{
		JobID: uuidOf(a.JobID), Attempt: int32(a.N),
		ResponseMs: pgtype.Int4{Int32: int32(a.Ms), Valid: a.Ms > 0},
		StatusCode: pgtype.Int4{Int32: int32(a.Status), Valid: a.Status > 0},
		Error:      pgtype.Text{String: a.Err, Valid: a.Err != ""},
	}
	if !a.NextAt.IsZero() {
		p.NextAttemptAt = pgtype.Timestamptz{Time: a.NextAt, Valid: true}
	}
	return l.Q.InsertWebhookDelivery(ctx, p)
}

// Pending implements Log.
func (l PGLog) Pending(ctx context.Context) ([]Pending, error) {
	rows, err := l.Q.ListPendingDeliveries(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Pending, 0, len(rows))
	for _, r := range rows {
		out = append(out, Pending{JobID: r.JobID.String(), NextN: int(r.Attempt) + 1, At: r.NextAttemptAt.Time})
	}
	return out, nil
}
