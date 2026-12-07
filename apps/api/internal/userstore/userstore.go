// Package userstore copies renders into a user's own S3-compatible bucket (the `storage` option).
// Targets are rows in storage_targets with AES-256-GCM encrypted credentials.
package userstore

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/hypergrapher/screenshot-api/apps/api/internal/auth"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/db"
	"github.com/hypergrapher/screenshot-api/apps/api/internal/netguard"
)

// ErrNotFound means the target does not exist or belongs to another user.
var ErrNotFound = errors.New("storage target not found")

// Target is a decrypted storage target.
type Target struct {
	Kind        string // s3 | r2
	Endpoint    string // required for r2 and S3-compatible services; empty means AWS S3
	Bucket      string
	Region      string
	AccessKeyID string
	Secret      string
}

// Targets loads a user's targets.
type Targets interface {
	Get(ctx context.Context, id, userID string) (Target, error)
}

// Uploader writes one object to a target.
type Uploader interface {
	Put(ctx context.Context, t Target, key, contentType string, body io.Reader, size int64) error
}

// PGTargets reads and decrypts targets from Postgres.
type PGTargets struct {
	Q             db.Querier
	EncryptionKey string
}

type credentialsJSON struct {
	AccessKeyID     string `json:"access_key_id"`
	SecretAccessKey string `json:"secret_access_key"`
}

// Get implements Targets.
func (p PGTargets) Get(ctx context.Context, id, userID string) (Target, error) {
	var u pgtype.UUID
	if err := u.Scan(id); err != nil || !u.Valid {
		return Target{}, ErrNotFound
	}
	row, err := p.Q.GetStorageTarget(ctx, db.GetStorageTargetParams{ID: u, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return Target{}, ErrNotFound
	}
	if err != nil {
		return Target{}, err
	}
	plain, err := auth.Decrypt(row.CredentialsEnc, p.EncryptionKey)
	if err != nil {
		return Target{}, err
	}
	var c credentialsJSON
	if err := json.Unmarshal([]byte(plain), &c); err != nil || c.AccessKeyID == "" || c.SecretAccessKey == "" {
		return Target{}, errors.New("storage target credentials are malformed")
	}
	return Target{
		Kind: row.Kind, Endpoint: row.Endpoint.String, Bucket: row.Bucket, Region: row.Region.String,
		AccessKeyID: c.AccessKeyID, Secret: c.SecretAccessKey,
	}, nil
}

// MinioUploader uploads with minio-go. Unless AllowPrivate, the connection itself refuses private
// addresses: the endpoint is user supplied, so it must not reach our network.
type MinioUploader struct{ AllowPrivate bool }

// Put implements Uploader.
func (m MinioUploader) Put(ctx context.Context, t Target, key, contentType string, body io.Reader, size int64) error {
	host, secure := "s3.amazonaws.com", true
	if t.Endpoint != "" {
		u, err := url.Parse(t.Endpoint)
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return errors.New("invalid storage endpoint")
		}
		host, secure = u.Host, u.Scheme == "https"
	}
	region := t.Region
	if region == "" && t.Kind == "r2" {
		region = "auto"
	}
	tr := &http.Transport{Proxy: nil, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 30 * time.Second}
	if !m.AllowPrivate {
		tr.DialContext = netguard.Dialer().DialContext
	}
	defer tr.CloseIdleConnections()
	c, err := minio.New(host, &minio.Options{
		Creds: credentials.NewStaticV4(t.AccessKeyID, t.Secret, ""), Secure: secure, Region: region, Transport: tr,
	})
	if err != nil {
		return err
	}
	_, err = c.PutObject(ctx, t.Bucket, key, body, size, minio.PutObjectOptions{ContentType: contentType})
	return err
}
