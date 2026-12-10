package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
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
	Status            int             `json:"status"`
	Body              json.RawMessage `json:"body"`
	StartedAt         float64         `json:"startedAt"`
	Ms                float64         `json:"ms"`
	ResponseStartMs   float64         `json:"responseStartMs"`
	ServerReceivedAt  float64         `json:"serverReceivedAt,omitempty"`
	ServerRespondedAt float64         `json:"serverRespondedAt,omitempty"`
	ClientReceivedAt  float64         `json:"clientReceivedAt"`
}

type preparedRequest struct {
	request *http.Request
	wire    []byte
}

func submit(dialer net.Dialer, prepared preparedRequest, releasedAt time.Time) (result, error) {
	start := time.Now()
	conn, err := dialer.Dial("tcp", prepared.request.URL.Host)
	if err != nil {
		return result{}, err
	}
	defer conn.Close()
	if err := conn.SetDeadline(releasedAt.Add(30 * time.Second)); err != nil {
		return result{}, err
	}
	if _, err := conn.Write(prepared.wire); err != nil {
		return result{}, err
	}
	res, err := http.ReadResponse(bufio.NewReader(conn), prepared.request)
	if err != nil {
		return result{}, err
	}
	defer res.Body.Close()
	received := time.Now()
	body, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	if err != nil {
		return result{}, err
	}
	if len(body) > 8192 || !json.Valid(body) {
		return result{}, errors.New("invalid redemption response")
	}
	serverReceivedAt, _ := strconv.ParseFloat(res.Header.Get("X-Lunch-Test-Received-Ms"), 64)
	serverRespondedAt, _ := strconv.ParseFloat(res.Header.Get("X-Lunch-Test-Response-Ms"), 64)
	return result{
		Status: res.StatusCode, Body: body, StartedAt: float64(start.UnixNano()) / 1e6,
		Ms:               float64(time.Since(releasedAt)) / float64(time.Millisecond),
		ResponseStartMs:  float64(received.Sub(releasedAt)) / float64(time.Millisecond),
		ServerReceivedAt: serverReceivedAt, ServerRespondedAt: serverRespondedAt,
		ClientReceivedAt: float64(received.UnixNano()) / 1e6,
	}, nil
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
	requests := make([]preparedRequest, len(workload.Scans))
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
		req.Close = true
		var wire bytes.Buffer
		if err := req.Write(&wire); err != nil {
			return err
		}
		requests[i] = preparedRequest{request: req, wire: wire.Bytes()}
	}

	// The HTTP request is prepared before the barrier. Each worker opens one
	// TCP connection and receives one complete response without a client pool.
	dialer := net.Dialer{Timeout: 30 * time.Second}
	start := make(chan struct{})
	var ready, finished sync.WaitGroup
	ready.Add(len(requests))
	finished.Add(len(requests))
	results := make([]result, len(requests))
	failures := make([]error, len(requests))
	var releasedAt time.Time
	for i, req := range requests {
		go func(i int, req preparedRequest) {
			defer finished.Done()
			ready.Done()
			<-start
			results[i], failures[i] = submit(dialer, req, releasedAt)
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
