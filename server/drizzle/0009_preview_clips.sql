ALTER TABLE "assets" ADD COLUMN "clip_path" text;--> statement-breakpoint
CREATE INDEX "assets_clip_path_idx" ON "assets" USING btree ("clip_path");