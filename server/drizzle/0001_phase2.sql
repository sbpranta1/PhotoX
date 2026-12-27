CREATE TABLE "album_members" (
	"album_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_members_album_id_user_id_pk" PRIMARY KEY("album_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "duplicate_dismissals" (
	"owner_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_dismissals_owner_id_group_key_pk" PRIMARY KEY("owner_id","group_key")
);
--> statement-breakpoint
CREATE TABLE "shared_link_assets" (
	"link_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "shared_link_assets_link_id_asset_id_pk" PRIMARY KEY("link_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "shared_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"token_enc" text NOT NULL,
	"type" text NOT NULL,
	"album_id" uuid,
	"title" text,
	"description" text,
	"password_hash" text,
	"allow_download" boolean DEFAULT true NOT NULL,
	"show_metadata" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "phash" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "encoded_video_path" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "album_members" ADD CONSTRAINT "album_members_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_members" ADD CONSTRAINT "album_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_link_assets" ADD CONSTRAINT "shared_link_assets_link_id_shared_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."shared_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_link_assets" ADD CONSTRAINT "shared_link_assets_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_links" ADD CONSTRAINT "shared_links_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_links" ADD CONSTRAINT "shared_links_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "album_members_user_idx" ON "album_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "shared_link_assets_asset_idx" ON "shared_link_assets" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_links_token_uq" ON "shared_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "shared_links_owner_idx" ON "shared_links" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "assets_owner_place_idx" ON "assets" USING btree ("owner_id","country","city");