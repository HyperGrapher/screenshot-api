// Package jobs turns render requests into JetStream jobs and dispatches them to the worker.
package jobs

import (
	"context"
	"fmt"
	"time"
)

// Job is the unit published to RENDER_JOBS. The format stays identical when the worker later
// switches from HTTP push to pull consumers.
type Job struct {
	ID         string         `json:"job_id"`
	UserID     string         `json:"user_id"`
	CacheKey   string         `json:"cache_key"`
	ObjectKey  string         `json:"object_key"`
	Options    map[string]any `json:"options"`
	TTLSeconds int            `json:"ttl_seconds"`
	Deadline   time.Time      `json:"deadline"`
}

// Result is what the worker returns after rendering and uploading.
type Result struct {
	Key     string             `json:"key"`
	Size    int64              `json:"size"`
	Mime    string             `json:"mime"`
	Timings map[string]float64 `json:"timings,omitempty"`
}

// RenderError carries an API error code (packages/schema) from the worker or the dispatcher.
type RenderError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RenderError) Error() string { return fmt.Sprintf("%s: %s", e.Code, e.Message) }

// Renderer performs one render attempt. Implementations return *RenderError for terminal failures
// and ErrBusy when the worker is at capacity.
type Renderer interface {
	Render(ctx context.Context, job Job) (Result, error)
}
