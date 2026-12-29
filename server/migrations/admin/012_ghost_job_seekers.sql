-- Ghost job seekers (Job Seeker project): more kinds of what members did with a ghost.
--  shown / unshown: a Super Admin let an employer see a ghost job seeker, or took them off its list;
--  employer_invited: an employer invited a ghost job seeker to a job; ghost_applied: a Super Admin applied, as the
--  ghost job seeker, to an employer's job. accounts.is_ghost now also marks job seeker ghosts.
ALTER TABLE ghost_events DROP CONSTRAINT IF EXISTS ghost_events_kind_check;
ALTER TABLE ghost_events ADD CONSTRAINT ghost_events_kind_check
  CHECK (kind IN ('invited', 'applied', 'messaged', 'reported', 'hidden', 'unhidden', 'shown', 'unshown', 'employer_invited', 'ghost_applied'));
