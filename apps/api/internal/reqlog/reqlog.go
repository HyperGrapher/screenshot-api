// Package reqlog batches request-log rows so Postgres is written every few seconds, not per request.
package reqlog

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
)

// Entry is one row of the `requests` table.
type Entry struct {
	UserID     string
	APIKeyID   string
	At         time.Time
	Source     string // url | html | markdown
	TargetHost string
	Format     string
	Status     int
	ErrorCode  string
	CacheHit   bool
	DurationMs int
	Bytes      int64
	ObjectKey  string
}

// Sink writes a batch.
type Sink interface {
	WriteBatch(ctx context.Context, batch []Entry) error
}

// Writer buffers entries and flushes them in batches.
type Writer struct {
	sink      Sink
	maxBatch  int
	mu        sync.Mutex
	buf       []Entry
	flushSoon chan struct{}
}

// New returns a Writer that flushes when maxBatch entries are waiting or when Run's ticker fires.
func New(sink Sink, maxBatch int) *Writer {
	return &Writer{sink: sink, maxBatch: maxBatch, flushSoon: make(chan struct{}, 1)}
}

// maxBuffered bounds memory if the database is down for a long time; the oldest rows are dropped.
const maxBuffered = 10_000

// Add queues an entry. It never blocks the request.
func (w *Writer) Add(e Entry) {
	w.mu.Lock()
	if len(w.buf) >= maxBuffered {
		w.buf = w.buf[1:]
		slog.Warn("request log buffer full; dropping the oldest entry")
	}
	w.buf = append(w.buf, e)
	full := len(w.buf) >= w.maxBatch
	w.mu.Unlock()
	if full {
		select {
		case w.flushSoon <- struct{}{}:
		default:
		}
	}
}

// Flush writes everything buffered. On failure the entries are put back for the next flush.
func (w *Writer) Flush(ctx context.Context) {
	w.mu.Lock()
	batch := w.buf
	w.buf = nil
	w.mu.Unlock()
	if len(batch) == 0 {
		return
	}
	if err := w.sink.WriteBatch(ctx, batch); err != nil {
		slog.Error("request log flush failed; will retry", "err", err, "rows", len(batch))
		w.mu.Lock()
		w.buf = append(batch, w.buf...)
		w.mu.Unlock()
	}
}

// Run flushes every interval (and early when a batch fills) until ctx ends, then once more.
func (w *Writer) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			fctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			w.Flush(fctx)
			cancel()
			return
		case <-t.C:
			w.Flush(ctx)
		case <-w.flushSoon:
			w.Flush(ctx)
		}
	}
}

// PGSink writes batches with COPY.
type PGSink struct{ Q db.Querier }

// WriteBatch implements Sink.
func (s PGSink) WriteBatch(ctx context.Context, batch []Entry) error {
	rows := make([]db.InsertRequestsParams, len(batch))
	for i, e := range batch {
		var key pgtype.UUID
		_ = key.Scan(e.APIKeyID)
		rows[i] = db.InsertRequestsParams{
			UserID: e.UserID, ApiKeyID: key, CreatedAt: pgtype.Timestamptz{Time: e.At, Valid: true},
			Source: e.Source, TargetHost: text(e.TargetHost), Format: e.Format,
			Status: int32(e.Status), ErrorCode: text(e.ErrorCode), CacheHit: e.CacheHit,
			DurationMs: pgtype.Int4{Int32: int32(e.DurationMs), Valid: true},
			Bytes:      pgtype.Int8{Int64: e.Bytes, Valid: e.Bytes > 0},
			ObjectKey:  text(e.ObjectKey),
		}
	}
	_, err := s.Q.InsertRequests(ctx, rows)
	return err
}

func text(s string) pgtype.Text { return pgtype.Text{String: s, Valid: s != ""} }
