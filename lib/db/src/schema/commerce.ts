import {
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { cogsProductsTable } from "./cogs";
import { marketplaceConnectionsTable } from "./marketplace-connections";
import { companiesTable } from "./workspace";

export const commerceStateTable = pgTable(
  "commerce_state",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companiesTable.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    state: jsonb("state").notNull(),
    revision: integer("revision").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.companyId, table.kind] })],
);

export const productLabelCodesTable = pgTable("product_label_codes", {
  productId: uuid("product_id").notNull().references(() => cogsProductsTable.id, { onDelete: "cascade" }),
  marketplace: text("marketplace").notNull(),
  barcode: text("barcode").notNull(),
}, (table) => [
  primaryKey({ columns: [table.productId, table.marketplace, table.barcode] }),
  check("product_label_codes_marketplace_check", sql`${table.marketplace} IN ('ozon','wildberries')`),
]);

export const wbReviewReplySettingsTable = pgTable("wb_review_reply_settings", {
  companyId: uuid("company_id").primaryKey().references(() => companiesTable.id, { onDelete: "cascade" }),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  rules: jsonb("rules").notNull().default(sql`'[]'::jsonb`),
});

export const wbReviewReplyAttemptsTable = pgTable("wb_review_reply_attempts", {
  connectionId: integer("connection_id").notNull().references(() => marketplaceConnectionsTable.id, { onDelete: "cascade" }),
  reviewId: text("review_id").notNull(),
  status: text("status").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.connectionId, table.reviewId] })]);
