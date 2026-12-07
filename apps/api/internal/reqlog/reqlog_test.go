package reqlog

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type memSink struct {
	mu      sync.Mutex
	batches [][]Entry
	fail    bool
}

func (m *memSink) WriteBatch(_ context.Context, b []Entry) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return errors.New("db down")
	}
	m.batches = append(m.batches, b)
	return nil
}

func (m *memSink) rows() (n int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, b := range m.batches {
		n += len(b)
	}
	return n
}

func TestFlushWritesOneBatchAndKeepsOrder(t *testing.T) {
	s := &memSink{}
	w := New(s, 100)
	for i := 1; i <= 3; i++ {
		w.Add(Entry{Status: i})
	}
	w.Flush(context.Background())
	w.Flush(context.Background()) // nothing buffered: no empty write
	if len(s.batches) != 1 || len(s.batches[0]) != 3 || s.batches[0][0].Status != 1 || s.batches[0][2].Status != 3 {
		t.Fatalf("batches %+v", s.batches)
	}
}

func TestFailedFlushKeepsEntriesAndOrder(t *testing.T) {
	s := &memSink{fail: true}
	w := New(s, 100)
	w.Add(Entry{Status: 1})
	w.Flush(context.Background())
	w.Add(Entry{Status: 2})
	s.fail = false
	w.Flush(context.Background())
	if len(s.batches) != 1 || len(s.batches[0]) != 2 || s.batches[0][0].Status != 1 || s.batches[0][1].Status != 2 {
		t.Fatalf("batches %+v", s.batches)
	}
}

func TestRunFlushesWhenABatchFillsAndOnShutdown(t *testing.T) {
	s := &memSink{}
	w := New(s, 3)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { w.Run(ctx, time.Hour); close(done) }() // the ticker never fires: only size and shutdown can flush
	for i := 0; i < 3; i++ {
		w.Add(Entry{})
	}
	deadline := time.Now().Add(2 * time.Second)
	for s.rows() < 3 {
		if time.Now().After(deadline) {
			t.Fatal("a full batch should flush without waiting for the ticker")
		}
		time.Sleep(5 * time.Millisecond)
	}
	w.Add(Entry{})
	cancel()
	<-done
	if s.rows() != 4 {
		t.Fatalf("shutdown must flush the rest, rows = %d", s.rows())
	}
}
