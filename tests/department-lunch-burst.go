package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"
)

type scan struct {
	SessionToken   string  `json:"token"`
	ChallengeID    string  `json:"challengeId"`
	ChallengeToken string  `json:"challengeToken"`
	Latitude       float64 `json:"latitude"`
	Longitude      float64 `json:"longitude"`
}

type burst struct {
	Origin string `json:"origin"`
	Scans  []scan `json:"scans"`
}

type position struct {
	Latitude       float64 `json:"latitude"`
	Longitude      float64 `json:"longitude"`
	AccuracyMeters int     `json:"accuracyMeters"`
	CapturedAt     int64   `json:"capturedAt"`
}

type redemption struct {
	ChallengeID string   `json:"challengeId"`
	Token       string   `json:"token"`
	Location    position `json:"location"`
}

type result struct {
	Status          int             `json:"status"`
	Body            json.RawMessage `json:"body"`
	StartedAt       float64         `json:"startedAt"`
	Ms              float64         `json:"ms"`
	ResponseStartMs float64         `json:"responseStartMs"`
}

func submit(client *http.Client, req *http.Request, releasedAt time.Time) (result, error) {
	start := time.Now()
	res, err := client.Do(req)
	if err != nil {
		return result{}, err
	}
	defer res.Body.Close()
	responseStart := time.Since(releasedAt)
	body, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	if err != nil {
		return result{}, err
	}
	if len(body) > 8192 || !json.Valid(body) {
		return result{}, errors.New("invalid redemption response")
	}
	return result{res.StatusCode, body, float64(start.UnixNano()) / 1e6,
		float64(time.Since(releasedAt)) / float64(time.Millisecond),
		float64(responseStart) / float64(time.Millisecond)}, nil
}

func run() error {
	var workload burst
	if err := json.NewDecoder(os.Stdin).Decode(&workload); err != nil {
		return err
	}
	origin, err := url.Parse(workload.Origin)
	if err != nil || origin.Scheme != "http" || origin.Hostname() != "127.0.0.1" ||
		origin.Port() == "" || origin.User != nil || origin.Path != "" || origin.RawQuery != "" || origin.Fragment != "" {
		return errors.New("expected a disposable loopback HTTP origin")
	}
	if len(workload.Scans) == 0 || len(workload.Scans) > 1000 {
		return errors.New("expected 1 to 1,000 scans")
	}
	origin.Path = "/api/staff-attendance/lunch/redeem"
	requests := make([]*http.Request, len(workload.Scans))
	for i, scan := range workload.Scans {
		body, err := json.Marshal(redemption{scan.ChallengeID, scan.ChallengeToken,
			position{scan.Latitude, scan.Longitude, 10, time.Now().UnixMilli()}})
		if err != nil {
			return err
		}
		req, err := http.NewRequest(http.MethodPost, origin.String(), bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+scan.SessionToken)
		req.Header.Set("Content-Type", "application/json")
		requests[i] = req
	}

	transport := &http.Transport{DisableKeepAlives: true, DisableCompression: true}
	client := &http.Client{Transport: transport, Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	start := make(chan struct{})
	var ready, finished sync.WaitGroup
	ready.Add(len(requests))
	finished.Add(len(requests))
	results := make([]result, len(requests))
	failures := make([]error, len(requests))
	var releasedAt time.Time
	for i, req := range requests {
		go func(i int, req *http.Request) {
			defer finished.Done()
			ready.Done()
			<-start
			results[i], failures[i] = submit(client, req, releasedAt)
		}(i, req)
	}
	ready.Wait()
	releasedAt = time.Now()
	close(start)
	finished.Wait()
	for _, err := range failures {
		if err != nil {
			return err
		}
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
