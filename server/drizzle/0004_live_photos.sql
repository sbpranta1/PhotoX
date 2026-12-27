ALTER TABLE "assets" ADD COLUMN "live_photo_video_id" uuid;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "is_live_motion" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "live_photo_cid" text;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_live_photo_video_id_assets_id_fk" FOREIGN KEY ("live_photo_video_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assets_owner_cid_idx" ON "assets" USING btree ("owner_id","live_photo_cid");--> statement-breakpoint
CREATE INDEX "assets_live_video_idx" ON "assets" USING btree ("live_photo_video_id");