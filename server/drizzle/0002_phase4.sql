CREATE TABLE "album_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"album_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"asset_id" uuid,
	"kind" text NOT NULL,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "duo_members" (
	"duo_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"share_since" date,
	"auto_save" boolean DEFAULT false NOT NULL,
	CONSTRAINT "duo_members_duo_id_user_id_pk" PRIMARY KEY("duo_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "duos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"invited_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "is_locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "edits" jsonb;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "edited_thumb_path" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "edited_preview_path" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locked_pin_hash" text;--> statement-breakpoint
ALTER TABLE "album_activity" ADD CONSTRAINT "album_activity_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_activity" ADD CONSTRAINT "album_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_activity" ADD CONSTRAINT "album_activity_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duo_members" ADD CONSTRAINT "duo_members_duo_id_duos_id_fk" FOREIGN KEY ("duo_id") REFERENCES "public"."duos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duo_members" ADD CONSTRAINT "duo_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duos" ADD CONSTRAINT "duos_invited_by_id_users_id_fk" FOREIGN KEY ("invited_by_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "album_activity_album_idx" ON "album_activity" USING btree ("album_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "album_activity_like_uq" ON "album_activity" USING btree ("album_id","user_id",coalesce("asset_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE kind = 'like';--> statement-breakpoint
CREATE UNIQUE INDEX "duo_members_user_uq" ON "duo_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "assets_checksum_idx" ON "assets" USING btree ("checksum");--> statement-breakpoint
CREATE INDEX "assets_original_path_idx" ON "assets" USING btree ("storage_location_id","original_path");--> statement-breakpoint
CREATE INDEX "assets_thumb_path_idx" ON "assets" USING btree ("thumb_path");--> statement-breakpoint
CREATE INDEX "assets_preview_path_idx" ON "assets" USING btree ("preview_path");--> statement-breakpoint
CREATE INDEX "assets_encoded_path_idx" ON "assets" USING btree ("encoded_video_path");