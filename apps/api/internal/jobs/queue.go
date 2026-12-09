package jobs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/telemetry"
	"go.opentelemetry.io/otel/trace"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

const (
	streamName = "RENDER_JOBS"
	subject    = "render.jobs"
	consumer   = "dispatcher"
)

// Config for the embedded queue.
type Config struct {
	StoreDir    string // JetStream storage; empty uses a temp dir (tests)
	Concurrency int    // jobs in flight to the worker
	Renderer    Renderer
	// RetryDelay is the wait before re-sending a job the worker refused or could not be reached for.
	RetryDelay time.Duration
}

type outcome struct {
	res Result
	err error
}

// Queue is an in-process NATS server with a work-queue stream and a dispatcher that pushes jobs to
// the worker. Sync callers block in Submit; the job is durable in JetStream until acked.
type Queue struct {
	srv      *server.Server
	nc       *nats.Conn
	js       jetstream.JetStream
	cons     jetstream.ConsumeContext
	renderer Renderer
	retry    time.Duration

	mu      sync.Mutex
	waiters map[string]chan outcome
}

// NewQueue starts embedded JetStream and the dispatcher.
func NewQueue(ctx context.Context, cfg Config) (*Queue, error) {
	if cfg.Concurrency < 1 {
		cfg.Concurrency = 1
	}
	if cfg.RetryDelay <= 0 {
		cfg.RetryDelay = 500 * time.Millisecond
	}
	srv, err := server.NewServer(&server.Options{
		DontListen: true, // in-process only: no TCP port
		JetStream:  true,
		StoreDir:   cfg.StoreDir,
		NoLog:      true,
		NoSigs:     true,
		// Jobs carry inline html/markdown (up to 2 MiB each plus injected CSS/JS); the default is 1 MiB.
		MaxPayload: maxPayload,
	})
	if err != nil {
		return nil, fmt.Errorf("nats server: %w", err)
	}
	go srv.Start()
	if !srv.ReadyForConnections(10 * time.Second) {
		srv.Shutdown()
		return nil, errors.New("nats server did not become ready")
	}
	nc, err := nats.Connect("", nats.InProcessServer(srv))
	if err != nil {
		srv.Shutdown()
		return nil, err
	}
	js, err := jetstream.New(nc)
	if err != nil {
		nc.Close()
		srv.Shutdown()
		return nil, err
	}
	if _, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name:      streamName,
		Subjects:  []string{subject},
		Retention: jetstream.WorkQueuePolicy,
		Storage:   jetstream.FileStorage,
	}); err != nil {
		nc.Close()
		srv.Shutdown()
		return nil, fmt.Errorf("create stream: %w", err)
	}
	cons, err := js.CreateOrUpdateConsumer(ctx, streamName, jetstream.ConsumerConfig{
		Durable:       consumer,
		AckPolicy:     jetstream.AckExplicitPolicy,
		MaxDeliver:    3, // redelivery after an API crash; retries against a busy worker happen in-process
		AckWait:       90 * time.Second,
		MaxAckPending: cfg.Concurrency,
	})
	if err != nil {
		nc.Close()
		srv.Shutdown()
		return nil, fmt.Errorf("create consumer: %w", err)
	}
	q := &Queue{srv: srv, nc: nc, js: js, renderer: cfg.Renderer, retry: cfg.RetryDelay, waiters: map[string]chan outcome{}}
	q.cons, err = cons.Consume(func(msg jetstream.Msg) { go q.process(msg) })
	if err != nil {
		q.Close()
		return nil, err
	}
	return q, nil
}

// Ready reports whether JetStream is serving.
func (q *Queue) Ready() bool {
	return q.nc.IsConnected() && q.srv.Running() && q.srv.JetStreamEnabled()
}

// Close stops the dispatcher and the embedded server.
func (q *Queue) Close() {
	if q.cons != nil {
		q.cons.Stop()
	}
	q.nc.Close()
	q.srv.Shutdown()
	q.srv.WaitForShutdown()
}

// maxPayload is the largest job message the embedded server accepts.
const maxPayload = 8 * 1024 * 1024

// encodeJob marshals without HTML escaping: `<` would otherwise become six bytes and push a valid
// 2 Mi-character html field past maxPayload.
func encodeJob(job Job) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(job); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// Submit publishes job and waits for its result or ctx's end.
func (q *Queue) Submit(ctx context.Context, job Job) (Result, error) {
	ch := make(chan outcome, 1)
	q.mu.Lock()
	q.waiters[job.ID] = ch
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		delete(q.waiters, job.ID)
		q.mu.Unlock()
	}()

	data, err := encodeJob(job)
	if err != nil {
		return Result{}, err
	}
	if len(data) > maxPayload-64*1024 { // headroom for NATS headers
		return Result{}, &RenderError{Code: "invalid_options", Message: "The request is too large."}
	}
	// The trace context rides in the message headers so the dispatcher's spans join this trace.
	msg := &nats.Msg{Subject: subject, Data: data, Header: nats.Header{}}
	telemetry.Inject(ctx, http.Header(msg.Header))
	msg.Header.Set("Nats-Msg-Id", job.ID)
	msg.Header.Set("Enqueued-At", strconv.FormatInt(time.Now().UnixNano(), 10))
	if _, err := q.js.PublishMsg(ctx, msg); err != nil {
		return Result{}, fmt.Errorf("publish job: %w", err)
	}
	select {
	case o := <-ch:
		return o.res, o.err
	case <-ctx.Done():
		return Result{}, &RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
	}
}

func (q *Queue) process(msg jetstream.Msg) {
	var job Job
	if err := json.Unmarshal(msg.Data(), &job); err != nil {
		slog.Error("dropping malformed job", "err", err)
		_ = msg.Term()
		return
	}
	// Nobody is waiting for this job: the API restarted (async jobs come back through Resume) or the
	// caller gave up. Rendering it would be wasted work, and could double-render a resumed job.
	q.mu.Lock()
	_, waited := q.waiters[job.ID]
	q.mu.Unlock()
	if !waited {
		slog.Info("dropping job with no waiter", "job_id", job.ID)
		_ = msg.Term()
		return
	}
	ctx, cancel := context.WithDeadline(telemetry.Extract(context.Background(), http.Header(msg.Headers())), job.Deadline)
	defer cancel()

	// queue.wait: from publish until this dispatcher picked the job up.
	waitOpts := []trace.SpanStartOption{}
	if ns, err := strconv.ParseInt(msg.Headers().Get("Enqueued-At"), 10, 64); err == nil {
		enq := time.Unix(0, ns)
		waitOpts = append(waitOpts, trace.WithTimestamp(enq))
		telemetry.RecordQueueWait(ctx, time.Since(enq))
	}
	_, wait := telemetry.Tracer().Start(ctx, "queue.wait", waitOpts...)
	wait.End()
	dctx, dispatchSpan := telemetry.Start(ctx, "worker.dispatch")
	res, err := q.dispatch(dctx, job)
	telemetry.Fail(dispatchSpan, err)
	dispatchSpan.End()
	if err != nil {
		var re *RenderError
		if !errors.As(err, &re) {
			re = &RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
		}
		err = re
	}
	q.mu.Lock()
	ch := q.waiters[job.ID]
	q.mu.Unlock()
	if ch != nil {
		ch <- outcome{res: res, err: err}
	}
	_ = msg.Ack()
}

// maxConnectionLosses bounds re-dispatches of one job after the worker dropped the connection.
const maxConnectionLosses = 3

// dispatch sends the job to the worker, retrying while it is busy or unreachable, until the deadline.
// A deadline that expires while the worker kept refusing work is a capacity problem, not a slow render.
func (q *Queue) dispatch(ctx context.Context, job Job) (Result, error) {
	var last error
	lost := 0
	for {
		res, err := q.renderer.Render(ctx, job)
		var re *RenderError
		switch {
		case err == nil:
			return res, nil
		case errors.As(err, &re):
			return Result{}, re
		}
		last = err
		if errors.Is(err, ErrConnectionLost) {
			// The worker dropped the connection mid-render. A poison job (one that crashes the
			// browser or the process) must not crash-loop the worker until the deadline.
			if lost++; lost >= maxConnectionLosses {
				return Result{}, &RenderError{Code: "internal_error", Message: "the render worker crashed while rendering this request"}
			}
		}
		slog.Warn("render attempt failed, will retry", "job_id", job.ID, "err", err)
		select {
		case <-ctx.Done():
			if errors.Is(last, ErrBusy) {
				return Result{}, &RenderError{Code: "render_capacity_exceeded", Message: "all render workers are busy"}
			}
			return Result{}, &RenderError{Code: "render_timeout", Message: "render deadline exceeded"}
		case <-time.After(q.retry):
		}
	}
}
