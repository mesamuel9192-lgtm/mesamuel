-- Runs once, when the Docker volume is first created (local development only).
-- One database per Supabase project, plus a disposable test database for each.
CREATE DATABASE cjb_jobseeker OWNER careboard;
CREATE DATABASE cjb_employer OWNER careboard;
CREATE DATABASE cjb_website OWNER careboard;
CREATE DATABASE cjb_admin OWNER careboard;
CREATE DATABASE cjb_jobseeker_test OWNER careboard;
CREATE DATABASE cjb_employer_test OWNER careboard;
CREATE DATABASE cjb_website_test OWNER careboard;
CREATE DATABASE cjb_admin_test OWNER careboard;
