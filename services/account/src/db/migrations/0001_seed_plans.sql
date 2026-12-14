INSERT INTO "plans" ("code", "name", "daily_token_limit", "max_projects", "price_inr")
VALUES
  ('FREE', 'Free', 50000, 3, 0),
  ('PRO', 'Pro', 500000, 25, 499)
ON CONFLICT ("code") DO NOTHING;
