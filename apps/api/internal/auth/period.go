package auth

import "time"

// addMonths adds n calendar months in UTC, clamping the day to the target month's length
// (Jan 31 + 1 month = Feb 28 or 29). The clock time is kept.
func addMonths(t time.Time, n int) time.Time {
	t = t.UTC()
	first := time.Date(t.Year(), t.Month()+time.Month(n), 1, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), time.UTC)
	last := first.AddDate(0, 1, -1).Day()
	day := t.Day()
	if day > last {
		day = last
	}
	return time.Date(first.Year(), first.Month(), day, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), time.UTC)
}

// CurrentPeriod derives the subscription period that contains now from the stored one, by whole
// calendar months anchored on the stored start. Nothing rolls the stored columns over, so the
// stored period is only the anchor. packages/db/src/period.ts does the same; both pass
// testdata/period-cases.json. The stored period is returned as is when now precedes it.
func CurrentPeriod(start, end, now time.Time) (time.Time, time.Time) {
	start, end, now = start.UTC(), end.UTC(), now.UTC()
	if now.Before(start) || start.IsZero() {
		return start, end
	}
	for n := 0; n < 1200; n++ { // a century of months bounds the loop
		s, e := addMonths(start, n), addMonths(start, n+1)
		if !now.Before(s) && now.Before(e) {
			return s, e
		}
	}
	return start, end
}
