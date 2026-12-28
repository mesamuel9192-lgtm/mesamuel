-- A photo for an application on the company site's Careers page: added by the applicant (optional) or uploaded later
-- by a Super Admin in Admin → Applications at SkiledJob. Kept apart from the list, like the resume PDF.
CREATE TABLE company_application_photos (
  application_id bigint PRIMARY KEY REFERENCES company_applications (id) ON DELETE CASCADE,
  mime           text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  data           bytea NOT NULL CHECK (octet_length(data) <= 2097152),
  source         text NOT NULL CHECK (source IN ('applicant', 'admin')),
  uploaded_by    uuid REFERENCES admin_users (id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
