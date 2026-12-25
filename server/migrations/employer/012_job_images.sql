-- The employer's own image for a collected job: the picture its job page publishes for link previews (og:image),
-- read by the collector when it re-checks the page. Shown through the server (/api/jobs/{id}/image), never hot-linked.
ALTER TABLE jobs ADD COLUMN image_url text CHECK (image_url ~ '^https://' AND length(image_url) <= 1000);
