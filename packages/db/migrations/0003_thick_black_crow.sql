CREATE INDEX "api_keys_user_idx" ON "api_keys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "jobs_api_key_idx" ON "jobs" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "requests_api_key_idx" ON "requests" USING btree ("api_key_id");--> statement-breakpoint
CREATE INDEX "storage_targets_user_idx" ON "storage_targets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_job_attempt_idx" ON "webhook_deliveries" USING btree ("job_id","attempt" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_pending_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE next_attempt_at is not null;