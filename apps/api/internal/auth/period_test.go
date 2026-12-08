package auth

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestCurrentPeriodMatchesSharedCases(t *testing.T) {
	raw, err := os.ReadFile("../../../../testdata/period-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Name, Start, End, Now, WantStart, WantEnd string
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	p := func(s string) time.Time {
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, c := range f.Cases {
		t.Run(c.Name, func(t *testing.T) {
			s, e := CurrentPeriod(p(c.Start), p(c.End), p(c.Now))
			if !s.Equal(p(c.WantStart)) || !e.Equal(p(c.WantEnd)) {
				t.Fatalf("got %s .. %s, want %s .. %s", s.Format(time.RFC3339), e.Format(time.RFC3339), c.WantStart, c.WantEnd)
			}
		})
	}
}
