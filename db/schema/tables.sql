-- Собрано db/schema/dump.ts из базы после всех миграций. Руками не править:
-- изменение схемы — новая миграция, затем пересобрать (см. dump.ts).

-- ======================================================================
-- Таблица acad_answers
create table acad_answers (
  id uuid default gen_random_uuid() not null,
  attempt_id uuid not null,
  question_id uuid,
  question jsonb not null,
  answer jsonb default '{}'::jsonb not null,
  correct boolean,
  score numeric,
  comment text default ''::text not null,
  carried boolean default false not null,
  reviewed_by uuid,
  reviewed_at timestamp with time zone,
  constraint acad_answers_attempt_id_fkey FOREIGN KEY (attempt_id) REFERENCES acad_attempts(id) ON DELETE CASCADE,
  constraint acad_answers_comment_check CHECK (char_length(comment) <= 2000),
  constraint acad_answers_pkey PRIMARY KEY (id),
  constraint acad_answers_question_id_fkey FOREIGN KEY (question_id) REFERENCES acad_questions(id) ON DELETE SET NULL,
  constraint acad_answers_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX acad_answers_attempt_idx ON public.acad_answers USING btree (attempt_id);
CREATE INDEX acad_answers_question_idx ON public.acad_answers USING btree (question_id);
-- RLS: включена
create policy "acad_answers team read" on acad_answers for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица acad_assignments
create table acad_assignments (
  id uuid default gen_random_uuid() not null,
  course_id uuid not null,
  subject_type text not null,
  user_id uuid,
  role text,
  studio_ids uuid[] default '{}'::uuid[] not null,
  due_date date,
  due_days integer,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  access_role_id uuid,
  unit_id uuid,
  position_id uuid,
  with_subunits boolean default true not null,
  constraint acad_assignments_access_role_id_fkey FOREIGN KEY (access_role_id) REFERENCES access_roles(id) ON DELETE CASCADE,
  constraint acad_assignments_check1 CHECK (due_date IS NULL OR due_days IS NULL),
  constraint acad_assignments_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint acad_assignments_due_days_check CHECK (due_days IS NULL OR due_days >= 1 AND due_days <= 365),
  constraint acad_assignments_pkey PRIMARY KEY (id),
  constraint acad_assignments_position_id_fkey FOREIGN KEY (position_id) REFERENCES org_positions(id) ON DELETE CASCADE,
  constraint acad_assignments_role_check CHECK (role = ANY (ARRAY['owner'::text, 'admin'::text, 'trainer'::text])),
  constraint acad_assignments_subject_check CHECK (subject_type = 'user'::text AND user_id IS NOT NULL AND role IS NULL OR subject_type = 'role'::text AND role IS NOT NULL AND user_id IS NULL OR subject_type = 'access_role'::text AND access_role_id IS NOT NULL AND user_id IS NULL AND role IS NULL OR subject_type = 'unit'::text AND unit_id IS NOT NULL AND user_id IS NULL AND role IS NULL OR subject_type = 'position'::text AND position_id IS NOT NULL AND user_id IS NULL AND role IS NULL),
  constraint acad_assignments_subject_type_check CHECK (subject_type = ANY (ARRAY['user'::text, 'role'::text, 'access_role'::text, 'unit'::text, 'position'::text])),
  constraint acad_assignments_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint acad_assignments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX acad_assignments_course_idx ON public.acad_assignments USING btree (course_id);
CREATE INDEX acad_assignments_user_idx ON public.acad_assignments USING btree (user_id) WHERE (subject_type = 'user'::text);
CREATE UNIQUE INDEX acad_assignments_user_uidx ON public.acad_assignments USING btree (course_id, user_id) WHERE (subject_type = 'user'::text);
-- RLS: включена
create policy "acad_assignments creator write" on acad_assignments for all to authenticated
  using (( SELECT acad_can_create(auth.uid()) AS acad_can_create))
  with check (( SELECT acad_can_create(auth.uid()) AS acad_can_create));
create policy "acad_assignments team read" on acad_assignments for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
CREATE TRIGGER acad_assignments_bi BEFORE INSERT ON acad_assignments FOR EACH ROW EXECUTE FUNCTION acad_assignments_bi();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица acad_attempts
create table acad_attempts (
  id uuid default gen_random_uuid() not null,
  course_id uuid not null,
  step_id uuid not null,
  user_id uuid not null,
  attempt_no integer not null,
  status text not null,
  score numeric default 0 not null,
  max_score numeric default 0 not null,
  percent numeric default 0 not null,
  pass_percent integer not null,
  submitted_at timestamp with time zone default now() not null,
  reviewed_by uuid,
  reviewed_at timestamp with time zone,
  review_comment text default ''::text not null,
  constraint acad_attempts_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_attempts_pkey PRIMARY KEY (id),
  constraint acad_attempts_review_comment_check CHECK (char_length(review_comment) <= 4000),
  constraint acad_attempts_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint acad_attempts_status_check CHECK (status = ANY (ARRAY['review'::text, 'passed'::text, 'failed'::text])),
  constraint acad_attempts_step_id_fkey FOREIGN KEY (step_id) REFERENCES acad_steps(id) ON DELETE CASCADE,
  constraint acad_attempts_step_id_user_id_attempt_no_key UNIQUE (step_id, user_id, attempt_no),
  constraint acad_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX acad_attempts_course_idx ON public.acad_attempts USING btree (course_id, user_id);
CREATE INDEX acad_attempts_review_idx ON public.acad_attempts USING btree (submitted_at) WHERE (status = 'review'::text);
-- RLS: включена
create policy "acad_attempts read" on acad_attempts for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT acad_is_team(auth.uid()) AS acad_is_team));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица acad_completion_seen
create table acad_completion_seen (
  viewer_id uuid not null,
  course_id uuid not null,
  user_id uuid not null,
  seen_at timestamp with time zone default now() not null,
  constraint acad_completion_seen_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_completion_seen_pkey PRIMARY KEY (viewer_id, course_id, user_id),
  constraint acad_completion_seen_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint acad_completion_seen_viewer_id_fkey FOREIGN KEY (viewer_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица acad_courses
create table acad_courses (
  id uuid default gen_random_uuid() not null,
  folder_id uuid,
  title text not null,
  description text default ''::text not null,
  cover text,
  status text default 'draft'::text not null,
  sequential boolean default true not null,
  pass_percent integer default 80 not null,
  sort_order integer,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  published_at timestamp with time zone,
  default_due_days integer,
  constraint acad_courses_cover_check CHECK (cover IS NULL OR cover ~~ 'kbfile:academy/%'::text),
  constraint acad_courses_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint acad_courses_default_due_days_check CHECK (default_due_days IS NULL OR default_due_days >= 1 AND default_due_days <= 365),
  constraint acad_courses_description_check CHECK (char_length(description) <= 2000),
  constraint acad_courses_folder_id_fkey FOREIGN KEY (folder_id) REFERENCES acad_folders(id) ON DELETE SET NULL,
  constraint acad_courses_pass_percent_check CHECK (pass_percent >= 1 AND pass_percent <= 100),
  constraint acad_courses_pkey PRIMARY KEY (id),
  constraint acad_courses_status_check CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])),
  constraint acad_courses_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200),
  constraint acad_courses_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX acad_courses_folder_idx ON public.acad_courses USING btree (folder_id, sort_order);
-- RLS: включена
create policy "acad_courses creator write" on acad_courses for all to authenticated
  using (( SELECT acad_can_create(auth.uid()) AS acad_can_create))
  with check (( SELECT acad_can_create(auth.uid()) AS acad_can_create));
create policy "acad_courses team read" on acad_courses for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
CREATE TRIGGER acad_courses_ad AFTER DELETE ON acad_courses FOR EACH ROW EXECUTE FUNCTION acad_courses_ad();
CREATE TRIGGER acad_courses_biu BEFORE INSERT OR UPDATE ON acad_courses FOR EACH ROW EXECUTE FUNCTION acad_courses_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица acad_enrollments
create table acad_enrollments (
  course_id uuid not null,
  user_id uuid not null,
  started_at timestamp with time zone default now() not null,
  completed_at timestamp with time zone,
  last_activity_at timestamp with time zone default now() not null,
  constraint acad_enrollments_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_enrollments_pkey PRIMARY KEY (course_id, user_id),
  constraint acad_enrollments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX acad_enrollments_completed_idx ON public.acad_enrollments USING btree (completed_at DESC) WHERE (completed_at IS NOT NULL);
CREATE INDEX acad_enrollments_user_idx ON public.acad_enrollments USING btree (user_id);
-- RLS: включена
create policy "acad_enrollments read" on acad_enrollments for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT acad_is_team(auth.uid()) AS acad_is_team));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица acad_folders
create table acad_folders (
  id uuid default gen_random_uuid() not null,
  title text not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint acad_folders_pkey PRIMARY KEY (id),
  constraint acad_folders_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 80)
);
-- RLS: включена
create policy "acad_folders creator write" on acad_folders for all to authenticated
  using (( SELECT acad_can_create(auth.uid()) AS acad_can_create))
  with check (( SELECT acad_can_create(auth.uid()) AS acad_can_create));
create policy "acad_folders team read" on acad_folders for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица acad_lesson_done
create table acad_lesson_done (
  step_id uuid not null,
  user_id uuid not null,
  course_id uuid not null,
  done_at timestamp with time zone default now() not null,
  constraint acad_lesson_done_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_lesson_done_pkey PRIMARY KEY (step_id, user_id),
  constraint acad_lesson_done_step_id_fkey FOREIGN KEY (step_id) REFERENCES acad_steps(id) ON DELETE CASCADE,
  constraint acad_lesson_done_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX acad_lesson_done_course_idx ON public.acad_lesson_done USING btree (course_id, user_id);
-- RLS: включена
create policy "acad_lesson_done read" on acad_lesson_done for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT acad_is_team(auth.uid()) AS acad_is_team));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица acad_questions
create table acad_questions (
  id uuid default gen_random_uuid() not null,
  step_id uuid not null,
  course_id uuid not null,
  sort_order integer,
  kind text not null,
  text text not null,
  options jsonb default '[]'::jsonb not null,
  points integer default 1 not null,
  allow_file boolean default false not null,
  explanation text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  review_notes text default ''::text not null,
  constraint acad_questions_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_questions_explanation_check CHECK (char_length(explanation) <= 2000),
  constraint acad_questions_kind_check CHECK (kind = ANY (ARRAY['single'::text, 'multiple'::text, 'open'::text])),
  constraint acad_questions_options_check CHECK (jsonb_typeof(options) = 'array'::text),
  constraint acad_questions_pkey PRIMARY KEY (id),
  constraint acad_questions_points_check CHECK (points >= 1 AND points <= 100),
  constraint acad_questions_review_notes_check CHECK (char_length(review_notes) <= 2000),
  constraint acad_questions_step_id_fkey FOREIGN KEY (step_id) REFERENCES acad_steps(id) ON DELETE CASCADE,
  constraint acad_questions_text_check CHECK (char_length(btrim(text)) >= 1 AND char_length(btrim(text)) <= 2000)
);
CREATE INDEX acad_questions_step_idx ON public.acad_questions USING btree (step_id, sort_order);
-- RLS: включена
create policy "acad_questions creator write" on acad_questions for all to authenticated
  using (( SELECT acad_can_create(auth.uid()) AS acad_can_create))
  with check (( SELECT acad_can_create(auth.uid()) AS acad_can_create));
create policy "acad_questions team read" on acad_questions for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
CREATE TRIGGER acad_questions_aiud AFTER INSERT OR DELETE OR UPDATE ON acad_questions FOR EACH ROW EXECUTE FUNCTION acad_questions_aiud();
CREATE TRIGGER acad_questions_biu BEFORE INSERT OR UPDATE ON acad_questions FOR EACH ROW EXECUTE FUNCTION acad_questions_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица acad_staff
create table acad_staff (
  user_id uuid not null,
  can_create boolean default false not null,
  can_review boolean default false not null,
  updated_at timestamp with time zone default now() not null,
  constraint acad_staff_pkey PRIMARY KEY (user_id),
  constraint acad_staff_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "acad_staff read" on acad_staff for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT acad_is_admin(auth.uid()) AS acad_is_admin));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица acad_steps
create table acad_steps (
  id uuid default gen_random_uuid() not null,
  course_id uuid not null,
  kind text not null,
  title text not null,
  content jsonb,
  sort_order integer,
  source_node_id uuid,
  source_published_at timestamp with time zone,
  pass_percent integer,
  content_updated_at timestamp with time zone,
  questions_updated_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint acad_steps_course_id_fkey FOREIGN KEY (course_id) REFERENCES acad_courses(id) ON DELETE CASCADE,
  constraint acad_steps_kind_check CHECK (kind = ANY (ARRAY['lesson'::text, 'quiz'::text])),
  constraint acad_steps_pass_percent_check CHECK (pass_percent IS NULL OR pass_percent >= 1 AND pass_percent <= 100),
  constraint acad_steps_pkey PRIMARY KEY (id),
  constraint acad_steps_source_node_id_fkey FOREIGN KEY (source_node_id) REFERENCES kb_nodes(id) ON DELETE SET NULL,
  constraint acad_steps_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)
);
CREATE INDEX acad_steps_course_idx ON public.acad_steps USING btree (course_id, sort_order);
CREATE INDEX acad_steps_source_idx ON public.acad_steps USING btree (source_node_id) WHERE (source_node_id IS NOT NULL);
-- RLS: включена
create policy "acad_steps creator write" on acad_steps for all to authenticated
  using (( SELECT acad_can_create(auth.uid()) AS acad_can_create))
  with check (( SELECT acad_can_create(auth.uid()) AS acad_can_create));
create policy "acad_steps team read" on acad_steps for select to authenticated
  using (( SELECT acad_is_team(auth.uid()) AS acad_is_team));
CREATE TRIGGER acad_steps_biu BEFORE INSERT OR UPDATE ON acad_steps FOR EACH ROW EXECUTE FUNCTION acad_steps_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица access_assignments
create table access_assignments (
  id uuid default gen_random_uuid() not null,
  role_id uuid not null,
  subject_type text not null,
  user_id uuid,
  unit_id uuid,
  position_id uuid,
  unit_members text default 'all'::text not null,
  with_subunits boolean default true not null,
  scope_type text default 'all'::text not null,
  scope_ids uuid[] default '{}'::uuid[] not null,
  valid_from timestamp with time zone,
  valid_until timestamp with time zone,
  note text,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  constraint access_assignments_check CHECK (subject_type = 'user'::text AND user_id IS NOT NULL AND unit_id IS NULL AND position_id IS NULL OR subject_type = 'unit'::text AND unit_id IS NOT NULL AND user_id IS NULL AND position_id IS NULL OR subject_type = 'position'::text AND position_id IS NOT NULL AND user_id IS NULL AND unit_id IS NULL),
  constraint access_assignments_check1 CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until > valid_from),
  constraint access_assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint access_assignments_note_check CHECK (note IS NULL OR char_length(note) <= 500),
  constraint access_assignments_pkey PRIMARY KEY (id),
  constraint access_assignments_position_id_fkey FOREIGN KEY (position_id) REFERENCES org_positions(id) ON DELETE CASCADE,
  constraint access_assignments_role_id_fkey FOREIGN KEY (role_id) REFERENCES access_roles(id) ON DELETE CASCADE,
  constraint access_assignments_scope_type_check CHECK (scope_type = ANY (ARRAY['all'::text, 'brands'::text, 'studios'::text, 'owned'::text])),
  constraint access_assignments_subject_type_check CHECK (subject_type = ANY (ARRAY['user'::text, 'unit'::text, 'position'::text])),
  constraint access_assignments_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint access_assignments_unit_members_check CHECK (unit_members = ANY (ARRAY['all'::text, 'heads'::text])),
  constraint access_assignments_user_id_fkey FOREIGN KEY (user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE
);
CREATE INDEX access_assignments_position_idx ON public.access_assignments USING btree (position_id) WHERE (position_id IS NOT NULL);
CREATE INDEX access_assignments_role_idx ON public.access_assignments USING btree (role_id);
CREATE INDEX access_assignments_unit_idx ON public.access_assignments USING btree (unit_id) WHERE (unit_id IS NOT NULL);
CREATE INDEX access_assignments_user_idx ON public.access_assignments USING btree (user_id) WHERE (user_id IS NOT NULL);
-- RLS: включена
create policy "access_assignments read" on access_assignments for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (( SELECT auth_access_rights() AS auth_access_rights)) && ARRAY['users.manage'::text, 'roles.manage'::text, 'audit.view'::text, 'structure.manage'::text]);
CREATE TRIGGER access_assignments_mark_aiud AFTER INSERT OR DELETE OR UPDATE ON access_assignments FOR EACH ROW EXECUTE FUNCTION access_assignments_mark();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица access_dirty
create table access_dirty (
  user_id uuid not null,
  constraint access_dirty_flush_aiu TRIGGER DEFERRABLE INITIALLY DEFERRED,
  constraint access_dirty_pkey PRIMARY KEY (user_id)
);
-- RLS: включена
CREATE CONSTRAINT TRIGGER access_dirty_flush_aiu AFTER INSERT ON access_dirty DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION access_dirty_flush();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица access_log
create table access_log (
  id bigint generated always as identity not null,
  at timestamp with time zone default now() not null,
  actor_id uuid,
  action text not null,
  target_user uuid,
  target_role uuid,
  summary text,
  details jsonb default '{}'::jsonb not null,
  constraint access_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint access_log_pkey PRIMARY KEY (id)
);
CREATE INDEX access_log_at_idx ON public.access_log USING btree (at DESC);
CREATE INDEX access_log_user_idx ON public.access_log USING btree (target_user, at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица access_permissions
create table access_permissions (
  key text not null,
  block text not null,
  label text not null,
  hint text,
  scope text not null,
  levels text[] default '{on}'::text[] not null,
  target text,
  sort_order integer default 0 not null,
  constraint access_permissions_pkey PRIMARY KEY (key),
  constraint access_permissions_scope_check CHECK (scope = ANY (ARRAY['studio'::text, 'network'::text])),
  constraint access_permissions_target_check CHECK (target = 'kb_base'::text)
);
-- RLS: включена
create policy "access_permissions read" on access_permissions for select to authenticated
  using (true);
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица access_reach_modes
create table access_reach_modes (
  role_id uuid not null,
  kind text not null,
  mode text not null,
  constraint access_reach_modes_kind_check CHECK (kind = ANY (ARRAY['see'::text, 'message'::text, 'task'::text, 'meet'::text])),
  constraint access_reach_modes_mode_check CHECK (mode = ANY (ARRAY['all'::text, 'list'::text])),
  constraint access_reach_modes_pkey PRIMARY KEY (role_id, kind),
  constraint access_reach_modes_role_id_fkey FOREIGN KEY (role_id) REFERENCES access_roles(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица access_reach_rights
create table access_reach_rights (
  user_id uuid not null,
  keys uuid[] not null,
  see_allow uuid[],
  see_deny uuid[],
  message_allow uuid[],
  message_deny uuid[],
  task_allow uuid[],
  task_deny uuid[],
  meet_allow uuid[],
  meet_deny uuid[],
  updated_at timestamp with time zone default now() not null,
  constraint access_reach_rights_pkey PRIMARY KEY (user_id),
  constraint access_reach_rights_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица access_reach_targets
create table access_reach_targets (
  id uuid default gen_random_uuid() not null,
  role_id uuid,
  user_id uuid,
  kind text not null,
  target_role_id uuid,
  target_unit_id uuid,
  target_user_id uuid,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  constraint access_reach_targets_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint access_reach_targets_kind_check CHECK (kind = ANY (ARRAY['see'::text, 'message'::text, 'task'::text, 'meet'::text])),
  constraint access_reach_targets_owner_check CHECK (num_nonnulls(role_id, user_id) = 1),
  constraint access_reach_targets_pkey PRIMARY KEY (id),
  constraint access_reach_targets_role_id_fkey FOREIGN KEY (role_id) REFERENCES access_roles(id) ON DELETE CASCADE,
  constraint access_reach_targets_target_check CHECK (num_nonnulls(target_role_id, target_unit_id, target_user_id) = 1),
  constraint access_reach_targets_target_role_id_fkey FOREIGN KEY (target_role_id) REFERENCES access_roles(id) ON DELETE CASCADE,
  constraint access_reach_targets_target_unit_id_fkey FOREIGN KEY (target_unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint access_reach_targets_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE,
  constraint access_reach_targets_user_id_fkey FOREIGN KEY (user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE
);
CREATE INDEX access_reach_targets_role_idx ON public.access_reach_targets USING btree (role_id) WHERE (role_id IS NOT NULL);
CREATE INDEX access_reach_targets_t_role_idx ON public.access_reach_targets USING btree (target_role_id) WHERE (target_role_id IS NOT NULL);
CREATE INDEX access_reach_targets_t_unit_idx ON public.access_reach_targets USING btree (target_unit_id) WHERE (target_unit_id IS NOT NULL);
CREATE INDEX access_reach_targets_t_user_idx ON public.access_reach_targets USING btree (target_user_id) WHERE (target_user_id IS NOT NULL);
CREATE UNIQUE INDEX access_reach_targets_uidx ON public.access_reach_targets USING btree (COALESCE(role_id, user_id), kind, COALESCE(target_role_id, target_unit_id, target_user_id));
CREATE INDEX access_reach_targets_user_idx ON public.access_reach_targets USING btree (user_id) WHERE (user_id IS NOT NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица access_role_permissions
create table access_role_permissions (
  id uuid default gen_random_uuid() not null,
  role_id uuid not null,
  perm_key text not null,
  target_id uuid,
  level text default 'on'::text not null,
  constraint access_role_permissions_perm_key_fkey FOREIGN KEY (perm_key) REFERENCES access_permissions(key) ON DELETE CASCADE,
  constraint access_role_permissions_pkey PRIMARY KEY (id),
  constraint access_role_permissions_role_id_fkey FOREIGN KEY (role_id) REFERENCES access_roles(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX access_role_permissions_uidx ON public.access_role_permissions USING btree (role_id, perm_key, COALESCE(target_id, '00000000-0000-0000-0000-000000000000'::uuid));
-- RLS: включена
create policy "access_role_permissions read" on access_role_permissions for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM access_roles r
  WHERE r.id = access_role_permissions.role_id)));
CREATE TRIGGER access_role_permissions_biu BEFORE INSERT OR UPDATE ON access_role_permissions FOR EACH ROW EXECUTE FUNCTION access_role_permissions_biu();
CREATE TRIGGER access_role_permissions_mark_aiud AFTER INSERT OR DELETE OR UPDATE ON access_role_permissions FOR EACH ROW EXECUTE FUNCTION access_role_permissions_mark();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица access_roles
create table access_roles (
  id uuid default gen_random_uuid() not null,
  name text not null,
  description text,
  color text,
  system_key text,
  locked boolean default false not null,
  personal_user_id uuid,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint access_roles_color_check CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'::text),
  constraint access_roles_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint access_roles_description_check CHECK (description IS NULL OR char_length(description) <= 1000),
  constraint access_roles_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 120),
  constraint access_roles_personal_user_id_fkey FOREIGN KEY (personal_user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE,
  constraint access_roles_personal_user_id_key UNIQUE (personal_user_id),
  constraint access_roles_pkey PRIMARY KEY (id),
  constraint access_roles_system_key_key UNIQUE (system_key),
  constraint access_roles_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX access_roles_name_uidx ON public.access_roles USING btree (lower(btrim(name))) WHERE (personal_user_id IS NULL);
-- RLS: включена
create policy "access_roles read" on access_roles for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user) AND (personal_user_id IS NULL OR personal_user_id = (( SELECT auth.uid() AS uid)) OR (( SELECT auth_access_rights() AS auth_access_rights)) && ARRAY['users.manage'::text, 'roles.manage'::text]));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица access_user_rights
create table access_user_rights (
  user_id uuid not null,
  portal boolean default false not null,
  rights text[] default '{}'::text[] not null,
  manage_all boolean default false not null,
  manage_studio_ids uuid[] default '{}'::uuid[] not null,
  effective jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone default now() not null,
  constraint access_user_rights_pkey PRIMARY KEY (user_id),
  constraint access_user_rights_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "access_user_rights read" on access_user_rights for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (( SELECT auth_access_rights() AS auth_access_rights)) && ARRAY['users.manage'::text, 'roles.manage'::text, 'audit.view'::text, 'structure.manage'::text]);
CREATE TRIGGER chat_sources_resync_rights_aiud AFTER INSERT OR DELETE OR UPDATE ON access_user_rights FOR EACH STATEMENT EXECUTE FUNCTION chat_sources_resync_all();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица admin_permissions
create table admin_permissions (
  user_id uuid not null,
  sections text[] default '{}'::text[] not null,
  updated_at timestamp with time zone default now() not null,
  constraint admin_permissions_pkey PRIMARY KEY (user_id),
  constraint admin_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "admin_permissions own select" on admin_permissions for select to authenticated
  using (user_id = auth.uid());
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица admin_shifts
create table admin_shifts (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  trainer_id uuid not null,
  shift_date date not null,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  constraint admin_shifts_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint admin_shifts_pkey PRIMARY KEY (id),
  constraint admin_shifts_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint admin_shifts_studio_id_shift_date_trainer_id_key UNIQUE (studio_id, shift_date, trainer_id),
  constraint admin_shifts_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX admin_shifts_date_idx ON public.admin_shifts USING btree (shift_date);
CREATE INDEX admin_shifts_trainer_idx ON public.admin_shifts USING btree (trainer_id, shift_date);
-- RLS: включена
create policy "admin_shifts staff" on admin_shifts for all to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section))
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица admin_studio_permissions
create table admin_studio_permissions (
  user_id uuid not null,
  studio_id uuid not null,
  sections text[] default '{}'::text[] not null,
  updated_at timestamp with time zone default now() not null,
  constraint admin_studio_permissions_pkey PRIMARY KEY (user_id, studio_id),
  constraint admin_studio_permissions_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint admin_studio_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX admin_studio_permissions_studio_idx ON public.admin_studio_permissions USING btree (studio_id);
-- RLS: включена
create policy "admin_studio_permissions own select" on admin_studio_permissions for select to authenticated
  using (user_id = auth.uid());
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица an_activity
create table an_activity (
  id bigint generated always as identity not null,
  session_id uuid not null,
  user_id uuid not null,
  dashboard text not null,
  recorded_at timestamp with time zone default now() not null,
  active_seconds integer not null,
  constraint an_activity_active_seconds_check CHECK (active_seconds > 0),
  constraint an_activity_pkey PRIMARY KEY (id),
  constraint an_activity_session_id_fkey FOREIGN KEY (session_id) REFERENCES an_activity_sessions(session_id) ON DELETE CASCADE,
  constraint an_activity_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX an_activity_user_time_idx ON public.an_activity USING btree (user_id, recorded_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_activity_sessions
create table an_activity_sessions (
  session_id uuid not null,
  user_id uuid not null,
  started_at timestamp with time zone default now() not null,
  last_seen_at timestamp with time zone default now() not null,
  last_active_at timestamp with time zone default now() not null,
  active_seconds integer default 0 not null,
  constraint an_activity_sessions_pkey PRIMARY KEY (session_id),
  constraint an_activity_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX an_activity_sessions_user_idx ON public.an_activity_sessions USING btree (user_id, last_seen_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_basis
create table an_amo_basis (
  connection_id bigint not null,
  field_value_id text not null,
  field_value_name text not null,
  is_unqualified boolean default false not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_amo_basis_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_basis_pkey PRIMARY KEY (connection_id, field_value_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_connections
create table an_amo_connections (
  id bigint generated by default as identity not null,
  name text not null,
  base_url text not null,
  is_active boolean default true not null,
  last_verified_at timestamp with time zone,
  last_verification_status integer,
  last_verification_details text default ''::text not null,
  token_updated_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_amo_connections_base_url_check CHECK (base_url ~ '^https://[a-z0-9.-]+(:[0-9]+)?$'::text),
  constraint an_amo_connections_base_url_key UNIQUE (base_url),
  constraint an_amo_connections_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 160),
  constraint an_amo_connections_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_history_state
create table an_amo_history_state (
  id boolean default true not null,
  started_at timestamp with time zone default now() not null,
  constraint an_amo_history_state_id_check CHECK (id),
  constraint an_amo_history_state_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_lead_events
create table an_amo_lead_events (
  connection_id bigint not null,
  amo_lead_id text not null,
  event_type text not null,
  detected_at timestamp with time zone default now() not null,
  constraint an_amo_lead_events_connection_id_amo_lead_id_fkey FOREIGN KEY (connection_id, amo_lead_id) REFERENCES an_amo_leads(connection_id, amo_lead_id) ON DELETE CASCADE,
  constraint an_amo_lead_events_event_type_check CHECK (event_type = ANY (ARRAY['booked'::text, 'attended'::text, 'paid'::text])),
  constraint an_amo_lead_events_pkey PRIMARY KEY (connection_id, amo_lead_id, event_type)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_leads
create table an_amo_leads (
  connection_id bigint not null,
  amo_lead_id text not null,
  created_at timestamp with time zone not null,
  updated_at timestamp with time zone not null,
  pipeline_id text not null,
  status_id text not null,
  responsible_user_id text default ''::text not null,
  responsible_name text default ''::text not null,
  brand text default ''::text not null,
  city text default ''::text not null,
  partner_name text default ''::text not null,
  automatic_source text default ''::text not null,
  responsible_source text default ''::text not null,
  effective_source text default ''::text not null,
  utm_source text default ''::text not null,
  utm_medium text default ''::text not null,
  utm_campaign text default ''::text not null,
  utm_content text default ''::text not null,
  utm_term text default ''::text not null,
  utm_referrer text default ''::text not null,
  is_booked smallint default 0 not null,
  is_attended smallint default 0 not null,
  is_paid smallint default 0 not null,
  is_closed smallint default 0 not null,
  close_basis_value_id text default ''::text not null,
  close_basis_value text default ''::text not null,
  is_qualified smallint default 1 not null,
  first_synced_at timestamp with time zone default now() not null,
  last_synced_at timestamp with time zone default now() not null,
  constraint an_amo_leads_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_leads_is_attended_check CHECK (is_attended = ANY (ARRAY[0, 1])),
  constraint an_amo_leads_is_booked_check CHECK (is_booked = ANY (ARRAY[0, 1])),
  constraint an_amo_leads_is_closed_check CHECK (is_closed = ANY (ARRAY[0, 1])),
  constraint an_amo_leads_is_paid_check CHECK (is_paid = ANY (ARRAY[0, 1])),
  constraint an_amo_leads_is_qualified_check CHECK (is_qualified = ANY (ARRAY[0, 1])),
  constraint an_amo_leads_pkey PRIMARY KEY (connection_id, amo_lead_id)
);
CREATE INDEX an_amo_leads_cohort ON public.an_amo_leads USING btree (brand, city, created_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_metadata
create table an_amo_metadata (
  connection_id bigint not null,
  pipelines jsonb default '[]'::jsonb not null,
  lead_fields jsonb default '[]'::jsonb not null,
  users jsonb default '[]'::jsonb not null,
  fetched_at timestamp with time zone default now() not null,
  constraint an_amo_metadata_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_metadata_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_ops_runs
create table an_amo_ops_runs (
  id bigint generated always as identity not null,
  connection_id bigint not null,
  day date not null,
  status text default 'running'::text not null,
  message text default ''::text not null,
  requests integer default 0 not null,
  leads integer default 0 not null,
  tasks integer default 0 not null,
  events integer default 0 not null,
  started_by uuid,
  started_at timestamp with time zone default now() not null,
  finished_at timestamp with time zone,
  constraint an_amo_ops_runs_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_ops_runs_pkey PRIMARY KEY (id),
  constraint an_amo_ops_runs_started_by_fkey FOREIGN KEY (started_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_amo_ops_runs_status_check CHECK (status = ANY (ARRAY['running'::text, 'success'::text, 'error'::text]))
);
CREATE INDEX an_amo_ops_runs_started_idx ON public.an_amo_ops_runs USING btree (started_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_ops_windows
create table an_amo_ops_windows (
  connection_id bigint not null,
  window_start bigint not null,
  window_end bigint not null,
  captured_at timestamp with time zone default now() not null,
  snapshot jsonb not null,
  constraint an_amo_ops_windows_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_ops_windows_pkey PRIMARY KEY (connection_id, window_start, window_end)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_pipeline_brands
create table an_amo_pipeline_brands (
  connection_id bigint not null,
  pipeline_id text not null,
  brand text not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_amo_pipeline_brands_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_amo_pipeline_brands_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_pipeline_brands_pkey PRIMARY KEY (connection_id, pipeline_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_responsibles
create table an_amo_responsibles (
  connection_id bigint not null,
  amo_user_id text not null,
  amo_user_name text not null,
  brand text not null,
  city text not null,
  partner_name text default ''::text not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_amo_responsibles_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_amo_responsibles_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 160),
  constraint an_amo_responsibles_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_responsibles_partner_name_check CHECK (char_length(partner_name) <= 160),
  constraint an_amo_responsibles_pkey PRIMARY KEY (connection_id, amo_user_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_settings
create table an_amo_settings (
  connection_id bigint not null,
  new_lead_pipeline_id text not null,
  auto_source_field_id text not null,
  manual_source_field_id text not null,
  booked_field_id text not null,
  attended_field_id text not null,
  paid_field_id text not null,
  close_basis_field_id text default ''::text not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_amo_settings_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_settings_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_snapshot_origins
create table an_amo_snapshot_origins (
  brand text not null,
  month text not null,
  actual_fixed_at timestamp with time zone not null,
  reason text not null,
  constraint an_amo_snapshot_origins_pkey PRIMARY KEY (brand, month)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_snapshots
create table an_amo_snapshots (
  brand text not null,
  month text not null,
  cutoff_at timestamp with time zone not null,
  captured_at timestamp with time zone default now() not null,
  rows jsonb not null,
  budgets jsonb not null,
  constraint an_amo_snapshots_month_check CHECK (month ~ '^\d{4}-\d{2}$'::text),
  constraint an_amo_snapshots_pkey PRIMARY KEY (brand, month)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_sync_runs
create table an_amo_sync_runs (
  id bigint generated by default as identity not null,
  connection_id bigint not null,
  started_at timestamp with time zone default now() not null,
  finished_at timestamp with time zone,
  mode text not null,
  status text not null,
  leads_received integer default 0 not null,
  leads_saved integer default 0 not null,
  details text default ''::text not null,
  constraint an_amo_sync_runs_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_sync_runs_mode_check CHECK (mode = ANY (ARRAY['manual'::text, 'full'::text, 'scheduled'::text])),
  constraint an_amo_sync_runs_pkey PRIMARY KEY (id),
  constraint an_amo_sync_runs_status_check CHECK (status = ANY (ARRAY['running'::text, 'success'::text, 'error'::text]))
);
CREATE INDEX an_amo_sync_runs_connection ON public.an_amo_sync_runs USING btree (connection_id, started_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_sync_state
create table an_amo_sync_state (
  connection_id bigint not null,
  last_success_at timestamp with time zone,
  last_started_at timestamp with time zone,
  is_running boolean default false not null,
  last_error text default ''::text not null,
  constraint an_amo_sync_state_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_amo_connections(id) ON DELETE CASCADE,
  constraint an_amo_sync_state_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_amo_versions
create table an_amo_versions (
  connection_id bigint not null,
  amo_lead_id text not null,
  observed_at timestamp with time zone not null,
  payload jsonb not null,
  constraint an_amo_versions_pkey PRIMARY KEY (connection_id, amo_lead_id, observed_at)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_api_keys
create table an_api_keys (
  id bigint generated always as identity not null,
  label text not null,
  key_hash text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  last_used_at timestamp with time zone,
  constraint an_api_keys_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_api_keys_key_hash_check CHECK (key_hash ~ '^[0-9a-f]{64}$'::text),
  constraint an_api_keys_key_hash_key UNIQUE (key_hash),
  constraint an_api_keys_label_check CHECK (char_length(btrim(label)) >= 1 AND char_length(btrim(label)) <= 200),
  constraint an_api_keys_label_key UNIQUE (label),
  constraint an_api_keys_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_api_requests
create table an_api_requests (
  id bigint generated always as identity not null,
  key_id bigint,
  method text not null,
  path text not null,
  query text default ''::text not null,
  status_code integer not null,
  response_bytes integer default 0 not null,
  requested_at timestamp with time zone default now() not null,
  constraint an_api_requests_key_id_fkey FOREIGN KEY (key_id) REFERENCES an_api_keys(id) ON DELETE SET NULL,
  constraint an_api_requests_pkey PRIMARY KEY (id)
);
CREATE INDEX an_api_requests_time_idx ON public.an_api_requests USING btree (requested_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_audit
create table an_audit (
  id bigint generated always as identity not null,
  user_id uuid,
  event text not null,
  details text,
  created_at timestamp with time zone default now() not null,
  constraint an_audit_details_check CHECK (details IS NULL OR char_length(details) <= 4000),
  constraint an_audit_event_check CHECK (char_length(event) >= 1 AND char_length(event) <= 100),
  constraint an_audit_pkey PRIMARY KEY (id),
  constraint an_audit_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX an_audit_created_idx ON public.an_audit USING btree (created_at DESC, id DESC);
CREATE INDEX an_audit_user_event_idx ON public.an_audit USING btree (user_id, event, created_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_avito_accounts
create table an_avito_accounts (
  id bigint generated always as identity not null,
  name text not null,
  avito_account_id text not null,
  city text not null,
  brand text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  last_checked_at timestamp with time zone,
  last_check_status integer,
  last_check_summary jsonb,
  constraint an_avito_accounts_avito_account_id_check CHECK (avito_account_id ~ '^[0-9]{1,200}$'::text),
  constraint an_avito_accounts_avito_account_id_key UNIQUE (avito_account_id),
  constraint an_avito_accounts_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_avito_accounts_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 200),
  constraint an_avito_accounts_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 200),
  constraint an_avito_accounts_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_avito_daily_stats
create table an_avito_daily_stats (
  account_id bigint not null,
  campaign_id text not null,
  stat_date date not null,
  shows bigint default 0 not null,
  clicks bigint default 0 not null,
  spent double precision default 0 not null,
  constraint an_avito_daily_stats_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_avito_accounts(id) ON DELETE CASCADE,
  constraint an_avito_daily_stats_pkey PRIMARY KEY (account_id, campaign_id, stat_date)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_avito_entities
create table an_avito_entities (
  account_id bigint not null,
  entity_type text not null,
  entity_id text not null,
  parent_campaign_id text default ''::text not null,
  parent_group_id text default ''::text not null,
  name text default ''::text not null,
  landing_url text default ''::text not null,
  utm_source text default ''::text not null,
  utm_medium text default ''::text not null,
  utm_campaign text default ''::text not null,
  utm_content text default ''::text not null,
  start_date date,
  synced_at timestamp with time zone not null,
  constraint an_avito_entities_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_avito_accounts(id) ON DELETE CASCADE,
  constraint an_avito_entities_entity_type_check CHECK (entity_type = ANY (ARRAY['campaigns'::text, 'groups'::text, 'creatives'::text])),
  constraint an_avito_entities_pkey PRIMARY KEY (account_id, entity_type, entity_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_avito_plans
create table an_avito_plans (
  month text not null,
  brand text not null,
  city text not null,
  applications_plan integer not null,
  target_cpl double precision not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_avito_plans_applications_plan_check CHECK (applications_plan >= 0),
  constraint an_avito_plans_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_avito_plans_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 200),
  constraint an_avito_plans_month_check CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'::text),
  constraint an_avito_plans_pkey PRIMARY KEY (month, brand, city),
  constraint an_avito_plans_target_cpl_check CHECK (target_cpl > 0::double precision AND target_cpl < 'Infinity'::double precision)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_content_communities
create table an_content_communities (
  id bigint generated always as identity not null,
  brand text not null,
  display_name text not null,
  city text not null,
  vk_community_id text not null,
  timezone text default 'Europe/Moscow'::text not null,
  trial_link text default ''::text not null,
  schedule_link text default ''::text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_content_communities_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_content_communities_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 1000),
  constraint an_content_communities_display_name_check CHECK (char_length(display_name) >= 1 AND char_length(display_name) <= 1000),
  constraint an_content_communities_pkey PRIMARY KEY (id),
  constraint an_content_communities_vk_community_id_check CHECK (vk_community_id ~ '^[0-9]{1,20}$'::text),
  constraint an_content_communities_vk_community_id_key UNIQUE (vk_community_id)
);
CREATE INDEX an_content_communities_brand_idx ON public.an_content_communities USING btree (brand, is_active, city);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_content_post_media
create table an_content_post_media (
  id bigint generated always as identity not null,
  post_id bigint not null,
  storage_path text not null,
  original_name text not null,
  mime_type text not null,
  size_bytes bigint default 0 not null,
  sort_order integer not null,
  created_at timestamp with time zone default now() not null,
  constraint an_content_post_media_pkey PRIMARY KEY (id),
  constraint an_content_post_media_post_id_fkey FOREIGN KEY (post_id) REFERENCES an_content_posts(id) ON DELETE CASCADE,
  constraint an_content_post_media_storage_path_key UNIQUE (storage_path)
);
-- RLS: включена
CREATE TRIGGER an_content_media_purge_ad AFTER DELETE ON an_content_post_media FOR EACH ROW EXECUTE FUNCTION an_content_media_purge_ad();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_content_post_targets
create table an_content_post_targets (
  post_id bigint not null,
  community_id bigint not null,
  rendered_body text not null,
  scheduled_at timestamp with time zone,
  status text default 'draft'::text not null,
  publication_status text default 'pending'::text not null,
  attempt_count integer default 0 not null,
  last_attempt_at timestamp with time zone,
  published_at timestamp with time zone,
  vk_post_id text default ''::text not null,
  vk_post_url text default ''::text not null,
  error_text text default ''::text not null,
  constraint an_content_post_targets_community_id_fkey FOREIGN KEY (community_id) REFERENCES an_content_communities(id) ON DELETE RESTRICT,
  constraint an_content_post_targets_pkey PRIMARY KEY (post_id, community_id),
  constraint an_content_post_targets_post_id_fkey FOREIGN KEY (post_id) REFERENCES an_content_posts(id) ON DELETE CASCADE,
  constraint an_content_post_targets_status_check CHECK (status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'cancelled'::text]))
);
CREATE INDEX an_content_targets_due_idx ON public.an_content_post_targets USING btree (status, publication_status, scheduled_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_content_posts
create table an_content_posts (
  id bigint generated always as identity not null,
  brand text not null,
  title text default ''::text not null,
  body text not null,
  publish_date text default ''::text not null,
  publish_time text default ''::text not null,
  status text default 'draft'::text not null,
  created_by uuid,
  created_by_name text default ''::text not null,
  publication_status text default 'pending'::text not null,
  published_count integer default 0 not null,
  error_count integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_content_posts_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_content_posts_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_content_posts_pkey PRIMARY KEY (id),
  constraint an_content_posts_status_check CHECK (status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'cancelled'::text]))
);
CREATE INDEX an_content_posts_brand_time_idx ON public.an_content_posts USING btree (brand, publish_date DESC, publish_time DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_basis_evidence
create table an_fb_basis_evidence (
  connection_id bigint not null,
  owner text not null,
  registration_id text not null,
  label text not null,
  reason_ref text default ''::text not null,
  lesson_time text default ''::text not null,
  captured_at bigint not null,
  constraint an_fb_basis_evidence_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_basis_evidence_pkey PRIMARY KEY (connection_id, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_basis_jobs
create table an_fb_basis_jobs (
  connection_id bigint not null,
  month text not null,
  owner text not null,
  lo text not null,
  hi text not null,
  page integer default 1 not null,
  seen integer default 0 not null,
  total integer,
  finished_at bigint default 0 not null,
  failed_at bigint default 0 not null,
  error text default ''::text not null,
  interval_seconds integer default 3600 not null,
  anchor text default ''::text not null,
  direction integer default 0 not null,
  passes integer default 1 not null,
  last_fingerprint text default ''::text not null,
  last_page integer default 0 not null,
  last_attempt bigint default 0 not null,
  constraint an_fb_basis_jobs_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_basis_jobs_pkey PRIMARY KEY (connection_id, month)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_basis_seen
create table an_fb_basis_seen (
  connection_id bigint not null,
  month text not null,
  registration_id text not null,
  constraint an_fb_basis_seen_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_basis_seen_pkey PRIMARY KEY (connection_id, month, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_basis_status
create table an_fb_basis_status (
  id integer not null,
  state text default 'not_authorized'::text not null,
  checked_at bigint,
  counts jsonb default '{}'::jsonb not null,
  constraint an_fb_basis_status_id_check CHECK (id = 1),
  constraint an_fb_basis_status_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_batch
create table an_fb_batch (
  id integer not null,
  active boolean default false not null,
  payload jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_fb_batch_id_check CHECK (id = 1),
  constraint an_fb_batch_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_city_targets
create table an_fb_city_targets (
  city text not null,
  amount_cents bigint not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint an_fb_city_targets_amount_cents_check CHECK (amount_cents >= 0 AND amount_cents <= '100000000000'::bigint),
  constraint an_fb_city_targets_city_check CHECK (char_length(btrim(city)) >= 1 AND char_length(btrim(city)) <= 200),
  constraint an_fb_city_targets_pkey PRIMARY KEY (city),
  constraint an_fb_city_targets_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_connections
create table an_fb_connections (
  id bigint generated always as identity not null,
  name text not null,
  brand text not null,
  city text not null,
  domain text not null,
  club_id text default ''::text not null,
  metadata jsonb default '{}'::jsonb not null,
  step_rules jsonb default '{}'::jsonb not null,
  source_rules jsonb default '{}'::jsonb not null,
  sync_state text default 'Не синхронизировано'::text not null,
  synced_at bigint,
  job_progress text default ''::text not null,
  full_sync boolean default false not null,
  marketing_disabled boolean default false not null,
  partner_name text default ''::text not null,
  sales_synced_at bigint,
  sales_payments_at bigint,
  sales_state text default 'Продажи ещё не загружены'::text not null,
  refund_checked_at bigint,
  refund_state text default 'Возвраты ещё не сверены'::text not null,
  sync_attempt_at bigint,
  job_started_at bigint,
  attendance_synced_at bigint,
  attendance_state text default 'Занятия ещё не загружены'::text not null,
  attendance_from text default ''::text not null,
  attendance_to text default ''::text not null,
  attendance_rules jsonb default '{}'::jsonb not null,
  studio_status text default 'active'::text not null,
  revenue_synced_at bigint,
  revenue_state text default 'Выручка ещё не загружена'::text not null,
  revenue_from text default ''::text not null,
  revenue_to text default ''::text not null,
  checks_path text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  constraint an_fb_connections_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_fb_connections_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 100),
  constraint an_fb_connections_domain_check CHECK (domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'::text),
  constraint an_fb_connections_domain_club_id_key UNIQUE (domain, club_id),
  constraint an_fb_connections_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 150),
  constraint an_fb_connections_partner_name_check CHECK (char_length(partner_name) <= 150),
  constraint an_fb_connections_pkey PRIMARY KEY (id),
  constraint an_fb_connections_studio_status_check CHECK (studio_status = ANY (ARRAY['active'::text, 'archived'::text]))
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_events
create table an_fb_events (
  connection_id bigint not null,
  event_id text not null,
  day text not null,
  end_at bigint not null,
  training_id text not null,
  training_name text not null,
  cancelled boolean not null,
  constraint an_fb_events_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_events_pkey PRIMARY KEY (connection_id, event_id)
);
CREATE INDEX an_fb_events_day_idx ON public.an_fb_events USING btree (connection_id, day, end_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_history
create table an_fb_history (
  connection_id bigint not null,
  contract_id text not null,
  client_id text not null,
  purchased_at bigint not null,
  price_cents bigint not null,
  constraint an_fb_history_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_history_pkey PRIMARY KEY (connection_id, contract_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_incremental
create table an_fb_incremental (
  connection_id bigint not null,
  scope text not null,
  endpoint text not null,
  params jsonb default '{}'::jsonb not null,
  object_path text default ''::text not null,
  cursor_at bigint default 0 not null,
  full_at bigint default 0 not null,
  pending_at bigint,
  constraint an_fb_incremental_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_incremental_pkey PRIMARY KEY (connection_id, scope)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_leads
create table an_fb_leads (
  connection_id bigint not null,
  lead_id text not null,
  client_key text not null,
  created_at bigint not null,
  step_id text not null,
  source_id text not null,
  constraint an_fb_leads_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_leads_pkey PRIMARY KEY (connection_id, lead_id)
);
CREATE INDEX an_fb_leads_created_idx ON public.an_fb_leads USING btree (connection_id, created_at, lead_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_nightly
create table an_fb_nightly (
  id integer not null,
  last_run_day text default ''::text not null,
  error text default ''::text not null,
  constraint an_fb_nightly_id_check CHECK (id = 1),
  constraint an_fb_nightly_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_payments
create table an_fb_payments (
  connection_id bigint not null,
  operation text not null,
  step_id text not null,
  contract_id text not null,
  client_id text not null,
  pay_at bigint not null,
  day text not null,
  amount_cents bigint not null,
  constraint an_fb_payments_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_payments_pkey PRIMARY KEY (connection_id, operation, step_id)
);
CREATE INDEX an_fb_payments_day_idx ON public.an_fb_payments USING btree (connection_id, day);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_records
create table an_fb_records (
  connection_id bigint not null,
  registration_id text not null,
  event_id text not null,
  client_key text not null,
  status text not null,
  constraint an_fb_records_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_records_pkey PRIMARY KEY (connection_id, registration_id)
);
CREATE INDEX an_fb_records_event_idx ON public.an_fb_records USING btree (connection_id, event_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_refund_audit
create table an_fb_refund_audit (
  connection_id bigint not null,
  contract_id text not null,
  reported_paid bigint not null,
  gross bigint not null,
  refund bigint not null,
  net bigint not null,
  effective_paid bigint,
  status text not null,
  constraint an_fb_refund_audit_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_refund_audit_pkey PRIMARY KEY (connection_id, contract_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_revenue_daily
create table an_fb_revenue_daily (
  connection_id bigint not null,
  day text not null,
  amount_cents bigint not null,
  constraint an_fb_revenue_daily_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_revenue_daily_pkey PRIMARY KEY (connection_id, day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_revenue_payments
create table an_fb_revenue_payments (
  connection_id bigint not null,
  operation text not null,
  step_id text not null,
  pay_at bigint not null,
  day text not null,
  amount_cents bigint not null,
  item_type text not null,
  constraint an_fb_revenue_payments_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_revenue_payments_pkey PRIMARY KEY (connection_id, operation, step_id)
);
CREATE INDEX an_fb_revenue_payments_day_idx ON public.an_fb_revenue_payments USING btree (connection_id, day);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_sales
create table an_fb_sales (
  connection_id bigint not null,
  contract_id text not null,
  client_id text not null,
  purchased_at bigint not null,
  price_cents bigint not null,
  paid_cents bigint not null,
  constraint an_fb_sales_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_sales_pkey PRIMARY KEY (connection_id, contract_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_staging
create table an_fb_staging (
  run uuid not null,
  kind text not null,
  seq bigint generated always as identity not null,
  rows jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint an_fb_staging_pkey PRIMARY KEY (run, kind, seq),
  constraint an_fb_staging_rows_check CHECK (jsonb_typeof(rows) = 'array'::text)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_basis
create table an_fb_trial_basis (
  connection_id bigint not null,
  owner text not null,
  registration_id text not null,
  event_id text not null,
  label text not null,
  captured_at bigint not null,
  imported_at bigint not null,
  constraint an_fb_trial_basis_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_basis_pkey PRIMARY KEY (connection_id, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_evidence
create table an_fb_trial_evidence (
  connection_id bigint not null,
  registration_id text not null,
  signature text not null,
  label text not null,
  is_trial integer not null,
  checked_at bigint not null,
  constraint an_fb_trial_evidence_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_evidence_pkey PRIMARY KEY (connection_id, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_overrides
create table an_fb_trial_overrides (
  connection_id bigint not null,
  owner text not null,
  registration_id text not null,
  kind smallint not null,
  constraint an_fb_trial_overrides_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_overrides_kind_check CHECK (kind = ANY (ARRAY['-1'::integer, 0, 1])),
  constraint an_fb_trial_overrides_pkey PRIMARY KEY (connection_id, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_products
create table an_fb_trial_products (
  connection_id bigint not null,
  kind text not null,
  item_id text not null,
  label text not null,
  is_trial integer not null,
  constraint an_fb_trial_products_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_products_kind_check CHECK (kind = ANY (ARRAY['contract'::text, 'registration'::text])),
  constraint an_fb_trial_products_pkey PRIMARY KEY (connection_id, kind, item_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_quality
create table an_fb_trial_quality (
  connection_id bigint not null,
  checked_at bigint not null,
  unknown_rows integer not null,
  received integer not null,
  reported integer,
  exhausted boolean not null,
  constraint an_fb_trial_quality_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_quality_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_service_catalog
create table an_fb_trial_service_catalog (
  connection_id bigint not null,
  owner text not null,
  service_id text not null,
  name text not null,
  is_trial integer not null,
  archived integer not null,
  constraint an_fb_trial_service_catalog_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_service_catalog_pkey PRIMARY KEY (connection_id, service_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_service_index
create table an_fb_trial_service_index (
  connection_id bigint not null,
  owner text not null,
  stamp text not null,
  constraint an_fb_trial_service_index_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_service_index_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_service_refs
create table an_fb_trial_service_refs (
  connection_id bigint not null,
  owner text not null,
  registration_id text not null,
  service_ids jsonb not null,
  constraint an_fb_trial_service_refs_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_service_refs_pkey PRIMARY KEY (connection_id, registration_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_service_rules
create table an_fb_trial_service_rules (
  connection_id bigint not null,
  owner text not null,
  mode text not null,
  selected jsonb default '[]'::jsonb not null,
  revision integer default 0 not null,
  constraint an_fb_trial_service_rules_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_service_rules_mode_check CHECK (mode = ANY (ARRAY['auto'::text, 'selected'::text])),
  constraint an_fb_trial_service_rules_pkey PRIMARY KEY (connection_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_trial_snapshots
create table an_fb_trial_snapshots (
  connection_id bigint not null,
  kind text not null,
  saved_at bigint not null,
  constraint an_fb_trial_snapshots_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_trial_snapshots_pkey PRIMARY KEY (connection_id, kind)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_user_studios
create table an_fb_user_studios (
  user_id uuid not null,
  connection_id bigint not null,
  domain text not null,
  club_id text not null,
  constraint an_fb_user_studios_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES an_fb_connections(id) ON DELETE CASCADE,
  constraint an_fb_user_studios_pkey PRIMARY KEY (user_id, connection_id),
  constraint an_fb_user_studios_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_fb_web_tokens
create table an_fb_web_tokens (
  token_hash text not null,
  expires_at timestamp with time zone not null,
  used_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint an_fb_web_tokens_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_fb_web_tokens_pkey PRIMARY KEY (token_hash)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_google_oauth_states
create table an_google_oauth_states (
  state_hash text not null,
  user_id uuid not null,
  expires_at timestamp with time zone not null,
  constraint an_google_oauth_states_pkey PRIMARY KEY (state_hash),
  constraint an_google_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_google_settings
create table an_google_settings (
  id boolean default true not null,
  sa_client_email text default ''::text not null,
  sa_updated_at timestamp with time zone,
  sa_updated_by uuid,
  drive_folder_id text default ''::text not null,
  drive_updated_at timestamp with time zone,
  drive_client_updated_at timestamp with time zone,
  constraint an_google_settings_id_check CHECK (id),
  constraint an_google_settings_pkey PRIMARY KEY (id),
  constraint an_google_settings_sa_updated_by_fkey FOREIGN KEY (sa_updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_alerts
create table an_inbox_alerts (
  user_id uuid not null,
  constraint an_inbox_alerts_pkey PRIMARY KEY (user_id),
  constraint an_inbox_alerts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_communities
create table an_inbox_communities (
  id bigint generated always as identity not null,
  vk_community_id bigint not null,
  display_name text not null,
  brand text not null,
  city text not null,
  callback_secret_hash text not null,
  callback_confirmation_code text not null,
  is_active boolean default true not null,
  connected_at timestamp with time zone default now() not null,
  last_verified_at timestamp with time zone,
  last_sync_at timestamp with time zone,
  is_demo boolean default false not null,
  constraint an_inbox_communities_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_inbox_communities_callback_confirmation_code_check CHECK (callback_confirmation_code ~ '^[A-Za-z0-9_-]+$'::text AND char_length(callback_confirmation_code) >= 4 AND char_length(callback_confirmation_code) <= 256),
  constraint an_inbox_communities_callback_secret_hash_check CHECK (callback_secret_hash ~ '^[0-9a-f]{64}$'::text),
  constraint an_inbox_communities_callback_secret_hash_key UNIQUE (callback_secret_hash),
  constraint an_inbox_communities_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 1000),
  constraint an_inbox_communities_display_name_check CHECK (char_length(display_name) >= 1 AND char_length(display_name) <= 1000),
  constraint an_inbox_communities_pkey PRIMARY KEY (id),
  constraint an_inbox_communities_vk_community_id_check CHECK (vk_community_id > 0),
  constraint an_inbox_communities_vk_community_id_key UNIQUE (vk_community_id)
);
CREATE INDEX an_inbox_communities_active_idx ON public.an_inbox_communities USING btree (is_active, brand, city);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_dialog_reads
create table an_inbox_dialog_reads (
  user_id uuid not null,
  dialog_id bigint not null,
  last_read_message_id bigint default 0 not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_inbox_dialog_reads_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_dialog_reads_pkey PRIMARY KEY (user_id, dialog_id),
  constraint an_inbox_dialog_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX an_inbox_dialog_reads_dialog_idx ON public.an_inbox_dialog_reads USING btree (dialog_id, user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_dialogs
create table an_inbox_dialogs (
  id bigint generated always as identity not null,
  community_id bigint not null,
  peer_id bigint not null,
  customer_vk_id bigint,
  customer_name text default ''::text not null,
  customer_avatar_url text default ''::text not null,
  status text default 'new'::text not null,
  assigned_user_id uuid,
  first_incoming_at timestamp with time zone,
  first_operator_reply_at timestamp with time zone,
  last_message_at timestamp with time zone,
  last_incoming_at timestamp with time zone,
  last_outgoing_at timestamp with time zone,
  closed_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  partner_city text default ''::text not null,
  constraint an_inbox_dialogs_assigned_user_id_fkey FOREIGN KEY (assigned_user_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_inbox_dialogs_community_id_fkey FOREIGN KEY (community_id) REFERENCES an_inbox_communities(id) ON DELETE RESTRICT,
  constraint an_inbox_dialogs_community_id_peer_id_key UNIQUE (community_id, peer_id),
  constraint an_inbox_dialogs_pkey PRIMARY KEY (id),
  constraint an_inbox_dialogs_status_check CHECK (status = ANY (ARRAY['new'::text, 'assigned'::text, 'waiting_customer'::text, 'closed'::text]))
);
CREATE INDEX an_inbox_dialogs_assignee_idx ON public.an_inbox_dialogs USING btree (assigned_user_id, status, last_message_at DESC);
CREATE INDEX an_inbox_dialogs_community_recent_idx ON public.an_inbox_dialogs USING btree (community_id, last_message_at DESC NULLS LAST, id DESC);
CREATE INDEX an_inbox_dialogs_queue_idx ON public.an_inbox_dialogs USING btree (community_id, status, last_message_at DESC);
CREATE INDEX an_inbox_dialogs_recent_idx ON public.an_inbox_dialogs USING btree (last_message_at DESC NULLS LAST, id DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_events
create table an_inbox_events (
  id bigint generated always as identity not null,
  dialog_id bigint,
  message_id bigint,
  actor_user_id uuid,
  event_type text not null,
  payload_json jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint an_inbox_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_inbox_events_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_events_message_id_fkey FOREIGN KEY (message_id) REFERENCES an_inbox_messages(id) ON DELETE CASCADE,
  constraint an_inbox_events_pkey PRIMARY KEY (id)
);
CREATE INDEX an_inbox_events_time_idx ON public.an_inbox_events USING btree (created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_favorites
create table an_inbox_favorites (
  user_id uuid not null,
  dialog_id bigint not null,
  constraint an_inbox_favorites_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_favorites_pkey PRIMARY KEY (user_id, dialog_id),
  constraint an_inbox_favorites_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_first_messages
create table an_inbox_first_messages (
  dialog_id bigint not null,
  first_message_at timestamp with time zone,
  checked_at timestamp with time zone,
  retry_after timestamp with time zone default now() not null,
  constraint an_inbox_first_messages_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_first_messages_pkey PRIMARY KEY (dialog_id)
);
CREATE INDEX an_inbox_first_messages_retry_idx ON public.an_inbox_first_messages USING btree (retry_after) WHERE (checked_at IS NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_messages
create table an_inbox_messages (
  id bigint generated always as identity not null,
  dialog_id bigint not null,
  community_id bigint not null,
  vk_message_id bigint not null,
  conversation_message_id bigint,
  direction text not null,
  body text default ''::text not null,
  vk_sender_id bigint,
  portal_sender_user_id uuid,
  sent_at timestamp with time zone not null,
  edited_at timestamp with time zone,
  raw_payload jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint an_inbox_messages_community_id_fkey FOREIGN KEY (community_id) REFERENCES an_inbox_communities(id) ON DELETE RESTRICT,
  constraint an_inbox_messages_community_id_vk_message_id_key UNIQUE (community_id, vk_message_id),
  constraint an_inbox_messages_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_messages_direction_check CHECK (direction = ANY (ARRAY['incoming'::text, 'outgoing'::text, 'service'::text])),
  constraint an_inbox_messages_pkey PRIMARY KEY (id),
  constraint an_inbox_messages_portal_sender_user_id_fkey FOREIGN KEY (portal_sender_user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX an_inbox_first_writer_idx ON public.an_inbox_messages USING btree (dialog_id, sent_at) WHERE ((direction = 'incoming'::text) AND ((vk_sender_id IS NULL) OR (vk_sender_id > 0)) AND (((raw_payload -> 'action'::text) IS NULL) OR ((raw_payload -> 'action'::text) = 'null'::jsonb)));
CREATE INDEX an_inbox_messages_dialog_id_idx ON public.an_inbox_messages USING btree (dialog_id, id DESC);
CREATE INDEX an_inbox_messages_dialog_time_idx ON public.an_inbox_messages USING btree (dialog_id, sent_at DESC);
CREATE INDEX an_inbox_messages_operator_time_idx ON public.an_inbox_messages USING btree (sent_at, portal_sender_user_id) WHERE (portal_sender_user_id IS NOT NULL);
-- RLS: включена
CREATE TRIGGER an_inbox_message_notify AFTER INSERT ON an_inbox_messages FOR EACH ROW EXECUTE FUNCTION an_inbox_notify();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_reply_templates
create table an_inbox_reply_templates (
  id bigint generated always as identity not null,
  title text not null,
  body text not null,
  created_by uuid,
  updated_by uuid,
  visibility text default 'personal'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  community_ids bigint[],
  constraint an_inbox_reply_templates_body_check CHECK (char_length(body) >= 1 AND char_length(body) <= 4096),
  constraint an_inbox_reply_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint an_inbox_reply_templates_pkey PRIMARY KEY (id),
  constraint an_inbox_reply_templates_title_check CHECK (char_length(title) >= 1 AND char_length(title) <= 100),
  constraint an_inbox_reply_templates_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_inbox_reply_templates_visibility_check CHECK (visibility = ANY (ARRAY['personal'::text, 'shared'::text]))
);
CREATE INDEX an_inbox_templates_owner_idx ON public.an_inbox_reply_templates USING btree (created_by);
CREATE INDEX an_inbox_templates_visibility_idx ON public.an_inbox_reply_templates USING btree (visibility);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_shared_reads
create table an_inbox_shared_reads (
  dialog_id bigint not null,
  last_read_message_id bigint not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_inbox_shared_reads_dialog_id_fkey FOREIGN KEY (dialog_id) REFERENCES an_inbox_dialogs(id) ON DELETE CASCADE,
  constraint an_inbox_shared_reads_pkey PRIMARY KEY (dialog_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_user_communities
create table an_inbox_user_communities (
  user_id uuid not null,
  community_id bigint not null,
  constraint an_inbox_user_communities_community_id_fkey FOREIGN KEY (community_id) REFERENCES an_inbox_communities(id) ON DELETE CASCADE,
  constraint an_inbox_user_communities_pkey PRIMARY KEY (user_id, community_id),
  constraint an_inbox_user_communities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_inbox_user_read_baselines
create table an_inbox_user_read_baselines (
  user_id uuid not null,
  initialized_at timestamp with time zone default now() not null,
  constraint an_inbox_user_read_baselines_pkey PRIMARY KEY (user_id),
  constraint an_inbox_user_read_baselines_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_job_runs
create table an_job_runs (
  id bigint generated always as identity not null,
  job text not null,
  started_at timestamp with time zone not null,
  finished_at timestamp with time zone default now() not null,
  status text not null,
  message text,
  details jsonb default '{}'::jsonb not null,
  constraint an_job_runs_pkey PRIMARY KEY (id),
  constraint an_job_runs_status_check CHECK (status = ANY (ARRAY['success'::text, 'partial'::text, 'error'::text]))
);
CREATE INDEX an_job_runs_job_idx ON public.an_job_runs USING btree (job, started_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_job_state
create table an_job_state (
  job text not null,
  enabled boolean default true not null,
  running_until timestamp with time zone,
  last_started_at timestamp with time zone,
  last_finished_at timestamp with time zone,
  last_status text,
  last_message text,
  last_duration_ms integer,
  constraint an_job_state_job_check CHECK (char_length(job) >= 1 AND char_length(job) <= 80),
  constraint an_job_state_last_status_check CHECK (last_status = ANY (ARRAY['success'::text, 'partial'::text, 'error'::text])),
  constraint an_job_state_pkey PRIMARY KEY (job)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_break_even
create table an_onec_break_even (
  sort_order integer not null,
  direction text,
  source_city text,
  source_partner text,
  amount text,
  studios_count text,
  source_status text,
  source_comment text,
  board_city text,
  board_partner text,
  match_status text,
  check_comment text,
  constraint an_onec_break_even_pkey PRIMARY KEY (sort_order)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_facts
create table an_onec_facts (
  slot smallint not null,
  item_id integer not null,
  day date not null,
  v1 double precision not null,
  v2 double precision not null,
  v3 double precision not null,
  v4 double precision not null,
  v5 double precision not null,
  v6 double precision not null,
  v7 double precision not null,
  v8 double precision not null,
  constraint an_onec_facts_pkey PRIMARY KEY (slot, item_id, day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_facts_1
create table an_onec_facts_1 (
  slot smallint not null,
  item_id integer not null,
  day date not null,
  v1 double precision not null,
  v2 double precision not null,
  v3 double precision not null,
  v4 double precision not null,
  v5 double precision not null,
  v6 double precision not null,
  v7 double precision not null,
  v8 double precision not null,
  constraint an_onec_facts_1_pkey PRIMARY KEY (slot, item_id, day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_facts_2
create table an_onec_facts_2 (
  slot smallint not null,
  item_id integer not null,
  day date not null,
  v1 double precision not null,
  v2 double precision not null,
  v3 double precision not null,
  v4 double precision not null,
  v5 double precision not null,
  v6 double precision not null,
  v7 double precision not null,
  v8 double precision not null,
  constraint an_onec_facts_2_pkey PRIMARY KEY (slot, item_id, day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_facts_3
create table an_onec_facts_3 (
  slot smallint not null,
  item_id integer not null,
  day date not null,
  v1 double precision not null,
  v2 double precision not null,
  v3 double precision not null,
  v4 double precision not null,
  v5 double precision not null,
  v6 double precision not null,
  v7 double precision not null,
  v8 double precision not null,
  constraint an_onec_facts_3_pkey PRIMARY KEY (slot, item_id, day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_files
create table an_onec_files (
  id uuid default gen_random_uuid() not null,
  kind text not null,
  name text not null,
  path text not null,
  size bigint not null,
  sha256 text,
  cleaned boolean default false not null,
  plan jsonb,
  uploaded_at timestamp with time zone default now() not null,
  uploaded_by uuid,
  constraint an_onec_files_kind_check CHECK (kind = ANY (ARRAY['cash'::text, 'sales'::text, 'classes'::text, 'visits'::text])),
  constraint an_onec_files_name_check CHECK (name ~* '\.xlsx$'::text AND length(name) >= 6 AND length(name) <= 200 AND name !~ '[/\\]'::text),
  constraint an_onec_files_path_key UNIQUE (path),
  constraint an_onec_files_pkey PRIMARY KEY (id),
  constraint an_onec_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'::text),
  constraint an_onec_files_size_check CHECK (size > 0),
  constraint an_onec_files_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX an_onec_files_name_uq ON public.an_onec_files USING btree (kind, lower(name));
-- RLS: включена
CREATE TRIGGER an_onec_files_purge_ad AFTER DELETE ON an_onec_files FOR EACH ROW EXECUTE FUNCTION an_onec_files_purge_ad();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_items
create table an_onec_items (
  slot smallint not null,
  id integer not null,
  report text not null,
  city text not null,
  studio text not null,
  dimension text not null,
  code text not null,
  status text not null,
  constraint an_onec_items_pkey PRIMARY KEY (slot, id),
  constraint an_onec_items_report_check CHECK (report = ANY (ARRAY['revenue'::text, 'sales'::text, 'activities'::text, 'funnel'::text, 'trial_products'::text, 'zero'::text]))
);
CREATE INDEX an_onec_items_scope ON ONLY public.an_onec_items USING btree (slot, report, city, studio);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_items_1
create table an_onec_items_1 (
  slot smallint not null,
  id integer not null,
  report text not null,
  city text not null,
  studio text not null,
  dimension text not null,
  code text not null,
  status text not null,
  constraint an_onec_items_1_pkey PRIMARY KEY (slot, id),
  constraint an_onec_items_report_check CHECK (report = ANY (ARRAY['revenue'::text, 'sales'::text, 'activities'::text, 'funnel'::text, 'trial_products'::text, 'zero'::text]))
);
CREATE INDEX an_onec_items_1_slot_report_city_studio_idx ON public.an_onec_items_1 USING btree (slot, report, city, studio);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_items_2
create table an_onec_items_2 (
  slot smallint not null,
  id integer not null,
  report text not null,
  city text not null,
  studio text not null,
  dimension text not null,
  code text not null,
  status text not null,
  constraint an_onec_items_2_pkey PRIMARY KEY (slot, id),
  constraint an_onec_items_report_check CHECK (report = ANY (ARRAY['revenue'::text, 'sales'::text, 'activities'::text, 'funnel'::text, 'trial_products'::text, 'zero'::text]))
);
CREATE INDEX an_onec_items_2_slot_report_city_studio_idx ON public.an_onec_items_2 USING btree (slot, report, city, studio);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_items_3
create table an_onec_items_3 (
  slot smallint not null,
  id integer not null,
  report text not null,
  city text not null,
  studio text not null,
  dimension text not null,
  code text not null,
  status text not null,
  constraint an_onec_items_3_pkey PRIMARY KEY (slot, id),
  constraint an_onec_items_report_check CHECK (report = ANY (ARRAY['revenue'::text, 'sales'::text, 'activities'::text, 'funnel'::text, 'trial_products'::text, 'zero'::text]))
);
CREATE INDEX an_onec_items_3_slot_report_city_studio_idx ON public.an_onec_items_3 USING btree (slot, report, city, studio);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_nomenclature
create table an_onec_nomenclature (
  sort_order integer not null,
  code text not null,
  names text default ''::text not null,
  category text default ''::text not null,
  direction text default ''::text not null,
  constraint an_onec_nomenclature_pkey PRIMARY KEY (sort_order)
);
CREATE INDEX an_onec_nomenclature_code ON public.an_onec_nomenclature USING btree (code);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_refs
create table an_onec_refs (
  ref text not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  source text not null,
  constraint an_onec_refs_pkey PRIMARY KEY (ref),
  constraint an_onec_refs_ref_check CHECK (ref = ANY (ARRAY['studios'::text, 'nomenclature'::text, 'break_even'::text])),
  constraint an_onec_refs_source_check CHECK (source = ANY (ARRAY['import'::text, 'edit'::text, 'run'::text])),
  constraint an_onec_refs_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_runs
create table an_onec_runs (
  id bigint generated always as identity not null,
  status text default 'queued'::text not null,
  answered jsonb default '[]'::jsonb not null,
  requested_by uuid,
  requested_at timestamp with time zone default now() not null,
  started_at timestamp with time zone,
  heartbeat_at timestamp with time zone,
  finished_at timestamp with time zone,
  cancel_requested boolean default false not null,
  progress text,
  log text[] default '{}'::text[] not null,
  review jsonb,
  result jsonb,
  error text,
  snapshot_id bigint,
  constraint an_onec_runs_pkey PRIMARY KEY (id),
  constraint an_onec_runs_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_onec_runs_status_check CHECK (status = ANY (ARRAY['queued'::text, 'running'::text, 'review'::text, 'answered'::text, 'done'::text, 'error'::text, 'cancelled'::text]))
);
CREATE UNIQUE INDEX an_onec_runs_one_active ON public.an_onec_runs USING btree ((true)) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text]));
CREATE INDEX an_onec_runs_recent ON public.an_onec_runs USING btree (id DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_snapshots
create table an_onec_snapshots (
  id bigint generated always as identity not null,
  slot smallint not null,
  state text not null,
  run_id bigint,
  meta jsonb,
  facts_seq integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  ready_at timestamp with time zone,
  activated_at timestamp with time zone,
  activated_by uuid,
  constraint an_onec_snapshots_activated_by_fkey FOREIGN KEY (activated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_onec_snapshots_pkey PRIMARY KEY (id),
  constraint an_onec_snapshots_run_id_fkey FOREIGN KEY (run_id) REFERENCES an_onec_runs(id) ON DELETE SET NULL,
  constraint an_onec_snapshots_slot_check CHECK (slot >= 1 AND slot <= 3),
  constraint an_onec_snapshots_state_check CHECK (state = ANY (ARRAY['building'::text, 'ready'::text, 'current'::text, 'previous'::text, 'discarded'::text]))
);
CREATE UNIQUE INDEX an_onec_snapshots_slot_live ON public.an_onec_snapshots USING btree (slot) WHERE (state <> 'discarded'::text);
CREATE UNIQUE INDEX an_onec_snapshots_state_one ON public.an_onec_snapshots USING btree (state) WHERE (state <> 'discarded'::text);
-- RLS: включена
CREATE TRIGGER an_onec_snapshots_audit_au AFTER UPDATE OF state ON an_onec_snapshots FOR EACH ROW EXECUTE FUNCTION an_onec_snapshots_audit_au();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_onec_studios
create table an_onec_studios (
  sort_order integer not null,
  studio text,
  status text,
  city text,
  partner text,
  comment text,
  constraint an_onec_studios_pkey PRIMARY KEY (sort_order)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_partner_cities
create table an_partner_cities (
  user_id uuid not null,
  city text not null,
  constraint an_partner_cities_city_check CHECK (char_length(btrim(city)) >= 1 AND char_length(btrim(city)) <= 200),
  constraint an_partner_cities_pkey PRIMARY KEY (user_id, city),
  constraint an_partner_cities_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_partner_city_settings
create table an_partner_city_settings (
  user_id uuid not null,
  city text not null,
  trial_price text,
  directions text,
  constraint an_partner_city_settings_directions_check CHECK (directions IS NULL OR char_length(directions) <= 2000),
  constraint an_partner_city_settings_pkey PRIMARY KEY (user_id, city),
  constraint an_partner_city_settings_trial_price_check CHECK (trial_price IS NULL OR char_length(trial_price) <= 200),
  constraint an_partner_city_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_partner_profiles
create table an_partner_profiles (
  user_id uuid not null,
  phone text,
  telegram text,
  max_messenger text,
  individual_entrepreneur text,
  inn text,
  updated_at timestamp with time zone default now() not null,
  constraint an_partner_profiles_individual_entrepreneur_check CHECK (individual_entrepreneur IS NULL OR char_length(individual_entrepreneur) <= 300),
  constraint an_partner_profiles_inn_check CHECK (inn IS NULL OR inn ~ '^([0-9]{10}|[0-9]{12})$'::text),
  constraint an_partner_profiles_max_messenger_check CHECK (max_messenger IS NULL OR char_length(max_messenger) <= 200),
  constraint an_partner_profiles_phone_check CHECK (phone IS NULL OR char_length(phone) <= 100),
  constraint an_partner_profiles_pkey PRIMARY KEY (user_id),
  constraint an_partner_profiles_telegram_check CHECK (telegram IS NULL OR char_length(telegram) <= 200),
  constraint an_partner_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_quiz_cities
create table an_quiz_cities (
  id bigint generated always as identity not null,
  slug text not null,
  city text not null,
  trial_price integer default 600 not null,
  completed_count text default '200+'::text not null,
  landing_version text default ''::text not null,
  locations jsonb default '[]'::jsonb not null,
  operator_name text default ''::text not null,
  operator_inn text default ''::text not null,
  spreadsheet_id text default ''::text not null,
  sheet_name text default 'Заявки квиза'::text not null,
  is_default boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_quiz_cities_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 300),
  constraint an_quiz_cities_city_key UNIQUE (city),
  constraint an_quiz_cities_completed_count_check CHECK (char_length(completed_count) <= 40),
  constraint an_quiz_cities_landing_version_check CHECK (char_length(landing_version) <= 80),
  constraint an_quiz_cities_locations_check CHECK (jsonb_typeof(locations) = 'array'::text),
  constraint an_quiz_cities_operator_inn_check CHECK (operator_inn ~ '^([0-9]{10}|[0-9]{12})?$'::text),
  constraint an_quiz_cities_operator_name_check CHECK (char_length(operator_name) <= 300),
  constraint an_quiz_cities_pkey PRIMARY KEY (id),
  constraint an_quiz_cities_sheet_name_check CHECK (char_length(sheet_name) >= 1 AND char_length(sheet_name) <= 100),
  constraint an_quiz_cities_slug_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,59}$'::text),
  constraint an_quiz_cities_slug_key UNIQUE (slug),
  constraint an_quiz_cities_spreadsheet_id_check CHECK (spreadsheet_id ~ '^[A-Za-z0-9_-]{0,200}$'::text),
  constraint an_quiz_cities_trial_price_check CHECK (trial_price >= 0 AND trial_price <= 1000000)
);
CREATE UNIQUE INDEX an_quiz_cities_one_default ON public.an_quiz_cities USING btree ((true)) WHERE is_default;
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_quiz_leads
create table an_quiz_leads (
  id bigint generated always as identity not null,
  created_at timestamp with time zone default now() not null,
  city text not null,
  name text not null,
  phone text not null,
  recommendation text default ''::text not null,
  pain text default ''::text not null,
  duration text default ''::text not null,
  barrier text default ''::text not null,
  utm jsonb default '{}'::jsonb not null,
  consent_at text not null,
  sheet_synced_at timestamp with time zone,
  sheet_error text default ''::text not null,
  constraint an_quiz_leads_barrier_check CHECK (char_length(barrier) <= 300),
  constraint an_quiz_leads_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 300),
  constraint an_quiz_leads_consent_at_check CHECK (char_length(consent_at) >= 1 AND char_length(consent_at) <= 80),
  constraint an_quiz_leads_duration_check CHECK (char_length(duration) <= 300),
  constraint an_quiz_leads_name_check CHECK (char_length(name) >= 2 AND char_length(name) <= 300),
  constraint an_quiz_leads_pain_check CHECK (char_length(pain) <= 300),
  constraint an_quiz_leads_phone_check CHECK (char_length(phone) >= 1 AND char_length(phone) <= 40),
  constraint an_quiz_leads_pkey PRIMARY KEY (id),
  constraint an_quiz_leads_recommendation_check CHECK (char_length(recommendation) <= 300),
  constraint an_quiz_leads_sheet_error_check CHECK (char_length(sheet_error) <= 240),
  constraint an_quiz_leads_utm_check CHECK (jsonb_typeof(utm) = 'object'::text)
);
CREATE INDEX an_quiz_leads_created_idx ON public.an_quiz_leads USING btree (created_at DESC, id DESC);
CREATE INDEX an_quiz_leads_pending_idx ON public.an_quiz_leads USING btree (id) WHERE (sheet_synced_at IS NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_rv_rows
create table an_rv_rows (
  id bigint generated always as identity not null,
  upload_id bigint not null,
  client_name text not null,
  studio text not null,
  studio_key text not null,
  client_group text default ''::text not null,
  age text default ''::text not null,
  gender text default ''::text not null,
  service text default ''::text not null,
  class_date text not null,
  class_time text default ''::text not null,
  trainer text default ''::text not null,
  rating_date text not null,
  rating double precision not null,
  comment text default ''::text not null,
  source_hash text not null,
  constraint an_rv_rows_pkey PRIMARY KEY (id),
  constraint an_rv_rows_rating_check CHECK (rating >= 0::double precision AND rating <= 5::double precision),
  constraint an_rv_rows_source_hash_key UNIQUE (source_hash)
);
CREATE INDEX an_rv_rows_rating_date ON public.an_rv_rows USING btree (rating_date);
CREATE INDEX an_rv_rows_studio_key ON public.an_rv_rows USING btree (studio_key);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_rv_staff_links
create table an_rv_staff_links (
  id bigint generated always as identity not null,
  user_id uuid not null,
  token text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_rv_staff_links_pkey PRIMARY KEY (id),
  constraint an_rv_staff_links_token_key UNIQUE (token),
  constraint an_rv_staff_links_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint an_rv_staff_links_user_id_key UNIQUE (user_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_rv_staff_responses
create table an_rv_staff_responses (
  id bigint generated always as identity not null,
  link_id bigint not null,
  rating integer not null,
  comment text default ''::text not null,
  partner_name text default ''::text not null,
  partner_city text default ''::text not null,
  professionalism_rating integer default 0 not null,
  professionalism_comment text default ''::text not null,
  next_steps_rating integer default 0 not null,
  next_steps_comment text default ''::text not null,
  submitted_at timestamp with time zone default now() not null,
  constraint an_rv_staff_responses_link_id_fkey FOREIGN KEY (link_id) REFERENCES an_rv_staff_links(id) ON DELETE CASCADE,
  constraint an_rv_staff_responses_next_steps_rating_check CHECK (next_steps_rating >= 0 AND next_steps_rating <= 5),
  constraint an_rv_staff_responses_pkey PRIMARY KEY (id),
  constraint an_rv_staff_responses_professionalism_rating_check CHECK (professionalism_rating >= 0 AND professionalism_rating <= 5),
  constraint an_rv_staff_responses_rating_check CHECK (rating >= 1 AND rating <= 10)
);
CREATE INDEX an_rv_staff_responses_link_date ON public.an_rv_staff_responses USING btree (link_id, submitted_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_rv_uploads
create table an_rv_uploads (
  id bigint generated always as identity not null,
  filename text not null,
  imported_by uuid,
  imported_by_name text default ''::text not null,
  imported_at timestamp with time zone default now() not null,
  row_count integer default 0 not null,
  period_from text default ''::text not null,
  period_to text default ''::text not null,
  constraint an_rv_uploads_filename_check CHECK (char_length(filename) <= 300),
  constraint an_rv_uploads_imported_by_fkey FOREIGN KEY (imported_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_rv_uploads_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_secrets
create table an_secrets (
  kind text not null,
  ref text not null,
  name text not null,
  ciphertext text not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint an_secrets_pkey PRIMARY KEY (kind, ref, name),
  constraint an_secrets_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_tg_settings
create table an_tg_settings (
  id boolean default true not null,
  bot_username text default ''::text not null,
  test_chat_id text default ''::text not null,
  gateway_url text default ''::text not null,
  last_test_at timestamp with time zone,
  last_test_status text default ''::text not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_tg_settings_bot_username_check CHECK (char_length(bot_username) <= 100),
  constraint an_tg_settings_gateway_url_check CHECK (char_length(gateway_url) <= 500),
  constraint an_tg_settings_id_check CHECK (id),
  constraint an_tg_settings_pkey PRIMARY KEY (id),
  constraint an_tg_settings_test_chat_id_check CHECK (test_chat_id ~ '^(-?\d{1,31})?$'::text)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_accounts
create table an_vk_accounts (
  id bigint generated by default as identity not null,
  name text not null,
  vk_account_id text not null,
  city text default ''::text not null,
  brand text default 'Lady Stretch'::text not null,
  partner_name text default ''::text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  last_verified_at timestamp with time zone,
  last_verification_status integer,
  constraint an_vk_accounts_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_vk_accounts_city_check CHECK (char_length(city) <= 200),
  constraint an_vk_accounts_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 500),
  constraint an_vk_accounts_partner_name_check CHECK (char_length(partner_name) <= 200),
  constraint an_vk_accounts_pkey PRIMARY KEY (id),
  constraint an_vk_accounts_vk_account_id_check CHECK (char_length(vk_account_id) >= 1 AND char_length(vk_account_id) <= 100),
  constraint an_vk_accounts_vk_account_id_key UNIQUE (vk_account_id)
);
-- RLS: включена
CREATE TRIGGER an_vk_accounts_secret_ad AFTER DELETE ON an_vk_accounts FOR EACH ROW EXECUTE FUNCTION an_vk_accounts_secret_ad();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_ad_plans
create table an_vk_ad_plans (
  account_id bigint not null,
  vk_plan_id text not null,
  name text default ''::text not null,
  payload jsonb default '{}'::jsonb not null,
  fetched_at timestamp with time zone default now() not null,
  constraint an_vk_ad_plans_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_ad_plans_pkey PRIMARY KEY (account_id, vk_plan_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_balances
create table an_vk_balances (
  id bigint generated by default as identity not null,
  account_id bigint not null,
  measured_at timestamp with time zone default now() not null,
  balance numeric not null,
  r_balance numeric default 0 not null,
  currency_balance_hold numeric default 0 not null,
  currency text default ''::text not null,
  raw_response_id bigint,
  constraint an_vk_balances_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_balances_pkey PRIMARY KEY (id),
  constraint an_vk_balances_raw_response_id_fkey FOREIGN KEY (raw_response_id) REFERENCES an_vk_raw_responses(id) ON DELETE SET NULL
);
CREATE INDEX an_vk_balances_account_time ON public.an_vk_balances USING btree (account_id, measured_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_budget_alerts
create table an_vk_budget_alerts (
  id bigint generated by default as identity not null,
  account_id bigint not null,
  stage text not null,
  balance numeric not null,
  average_daily_spend numeric not null,
  forecast_days numeric not null,
  recommended_topup numeric not null,
  period_start date not null,
  period_end date not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  resolved_at timestamp with time zone,
  constraint an_vk_budget_alerts_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_budget_alerts_pkey PRIMARY KEY (id),
  constraint an_vk_budget_alerts_stage_check CHECK (stage = ANY (ARRAY['warning'::text, 'critical'::text, 'zero'::text]))
);
CREATE INDEX an_vk_budget_alerts_active ON public.an_vk_budget_alerts USING btree (is_active, account_id, created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_budget_deliveries
create table an_vk_budget_deliveries (
  id bigint generated by default as identity not null,
  alert_id bigint not null,
  channel_id bigint not null,
  status text not null,
  details text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  constraint an_vk_budget_deliveries_alert_id_channel_id_key UNIQUE (alert_id, channel_id),
  constraint an_vk_budget_deliveries_alert_id_fkey FOREIGN KEY (alert_id) REFERENCES an_vk_budget_alerts(id) ON DELETE CASCADE,
  constraint an_vk_budget_deliveries_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES an_vk_partner_channels(id) ON DELETE CASCADE,
  constraint an_vk_budget_deliveries_pkey PRIMARY KEY (id),
  constraint an_vk_budget_deliveries_status_check CHECK (status = ANY (ARRAY['sent'::text, 'error'::text]))
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_budget_settings
create table an_vk_budget_settings (
  id boolean default true not null,
  is_enabled boolean default true not null,
  warning_days text default '3'::text not null,
  critical_days text default '1'::text not null,
  target_days integer default 7 not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_budget_settings_critical_days_check CHECK (critical_days ~ '^\d+(\.\d+)?$'::text),
  constraint an_vk_budget_settings_id_check CHECK (id),
  constraint an_vk_budget_settings_pkey PRIMARY KEY (id),
  constraint an_vk_budget_settings_target_days_check CHECK (target_days >= 1 AND target_days <= 365),
  constraint an_vk_budget_settings_warning_days_check CHECK (warning_days ~ '^\d+(\.\d+)?$'::text)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_daily_stats
create table an_vk_daily_stats (
  account_id bigint not null,
  vk_plan_id text not null,
  stat_date date not null,
  shows bigint default 0 not null,
  clicks bigint default 0 not null,
  goals bigint default 0 not null,
  spent numeric default 0 not null,
  not_ad_spent numeric default 0 not null,
  cpm numeric default 0 not null,
  cpc numeric default 0 not null,
  cpa numeric default 0 not null,
  ctr numeric default 0 not null,
  cr numeric default 0 not null,
  raw_response_id bigint,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_daily_stats_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_daily_stats_pkey PRIMARY KEY (account_id, vk_plan_id, stat_date),
  constraint an_vk_daily_stats_raw_response_id_fkey FOREIGN KEY (raw_response_id) REFERENCES an_vk_raw_responses(id) ON DELETE SET NULL
);
CREATE INDEX an_vk_daily_stats_date ON public.an_vk_daily_stats USING btree (stat_date, account_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lead_form_links
create table an_vk_lead_form_links (
  account_id bigint not null,
  vk_form_id text not null,
  vk_plan_id text not null,
  discovered_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_lead_form_links_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lead_form_links_pkey PRIMARY KEY (account_id, vk_form_id, vk_plan_id)
);
CREATE INDEX an_vk_lead_form_links_plan ON public.an_vk_lead_form_links USING btree (account_id, vk_plan_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lead_forms
create table an_vk_lead_forms (
  account_id bigint not null,
  vk_form_id text not null,
  name text default ''::text not null,
  status text default ''::text not null,
  payload jsonb default '{}'::jsonb not null,
  discovered_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_lead_forms_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lead_forms_pkey PRIMARY KEY (account_id, vk_form_id)
);
CREATE INDEX an_vk_lead_forms_account ON public.an_vk_lead_forms USING btree (account_id, updated_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lf_daily
create table an_vk_lf_daily (
  account_id bigint not null,
  stat_date date not null,
  applications_count integer default 0 not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_lf_daily_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lf_daily_pkey PRIMARY KEY (account_id, stat_date)
);
CREATE INDEX an_vk_lf_daily_date ON public.an_vk_lf_daily USING btree (stat_date, account_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lf_metric_leads
create table an_vk_lf_metric_leads (
  account_id bigint not null,
  vk_lead_id text not null,
  stat_date date not null,
  constraint an_vk_lf_metric_leads_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lf_metric_leads_pkey PRIMARY KEY (account_id, vk_lead_id)
);
CREATE INDEX an_vk_lf_metric_leads_date ON public.an_vk_lf_metric_leads USING btree (account_id, stat_date);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lf_sources
create table an_vk_lf_sources (
  account_id bigint not null,
  spreadsheet_id text not null,
  sheet_name text default 'Заявки'::text not null,
  starts_at timestamp with time zone default now() not null,
  is_enabled boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_lf_sources_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lf_sources_pkey PRIMARY KEY (account_id),
  constraint an_vk_lf_sources_sheet_name_check CHECK (char_length(sheet_name) >= 1 AND char_length(sheet_name) <= 200),
  constraint an_vk_lf_sources_spreadsheet_id_check CHECK (spreadsheet_id ~ '^[A-Za-z0-9_-]{1,200}$'::text)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_lf_submissions
create table an_vk_lf_submissions (
  id bigint generated by default as identity not null,
  account_id bigint not null,
  vk_form_id text not null,
  vk_lead_id text not null,
  created_at_vk text default ''::text not null,
  ad_plan_id text default ''::text not null,
  ad_group_id text default ''::text not null,
  banner_id text default ''::text not null,
  encrypted_payload text not null,
  payload_sha256 text not null,
  received_at timestamp with time zone default now() not null,
  sheet_status text default 'pending'::text not null,
  sheet_error text default ''::text not null,
  sheet_sent_at timestamp with time zone,
  constraint an_vk_lf_submissions_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_lf_submissions_account_id_vk_lead_id_key UNIQUE (account_id, vk_lead_id),
  constraint an_vk_lf_submissions_pkey PRIMARY KEY (id),
  constraint an_vk_lf_submissions_sheet_status_check CHECK (sheet_status = ANY (ARRAY['pending'::text, 'sent'::text, 'error'::text]))
);
CREATE INDEX an_vk_lf_submissions_pending ON public.an_vk_lf_submissions USING btree (account_id, sheet_status, received_at, id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_partner_channels
create table an_vk_partner_channels (
  id bigint generated by default as identity not null,
  partner_name text not null,
  chat_id text not null,
  chat_title text default ''::text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_partner_channels_chat_id_check CHECK (chat_id ~ '^-?\d{1,31}$'::text),
  constraint an_vk_partner_channels_chat_title_check CHECK (char_length(chat_title) <= 200),
  constraint an_vk_partner_channels_partner_name_check CHECK (char_length(partner_name) >= 1 AND char_length(partner_name) <= 200),
  constraint an_vk_partner_channels_partner_name_key UNIQUE (partner_name),
  constraint an_vk_partner_channels_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_plan_changes
create table an_vk_plan_changes (
  id bigint generated by default as identity not null,
  month text not null,
  brand text not null,
  city text not null,
  previous_applications_plan integer,
  previous_target_cpl double precision,
  applications_plan integer not null,
  target_cpl double precision not null,
  changed_by text default ''::text not null,
  changed_by_id uuid,
  changed_at timestamp with time zone default now() not null,
  constraint an_vk_plan_changes_changed_by_id_fkey FOREIGN KEY (changed_by_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint an_vk_plan_changes_pkey PRIMARY KEY (id)
);
CREATE INDEX an_vk_plan_changes_month ON public.an_vk_plan_changes USING btree (month, changed_at DESC, id DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_plans
create table an_vk_plans (
  month text not null,
  brand text not null,
  city text not null,
  applications_plan integer not null,
  target_cpl double precision not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_plans_applications_plan_check CHECK (applications_plan >= 0),
  constraint an_vk_plans_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_vk_plans_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 200),
  constraint an_vk_plans_month_check CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'::text),
  constraint an_vk_plans_pkey PRIMARY KEY (month, brand, city),
  constraint an_vk_plans_target_cpl_check CHECK (target_cpl > 0::double precision AND target_cpl < 'Infinity'::double precision)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_raw_responses
create table an_vk_raw_responses (
  id bigint generated by default as identity not null,
  account_id bigint not null,
  sync_run_id bigint,
  resource text not null,
  requested_at timestamp with time zone default now() not null,
  http_status integer not null,
  payload_sha256 text not null,
  payload_json text not null,
  constraint an_vk_raw_responses_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE CASCADE,
  constraint an_vk_raw_responses_pkey PRIMARY KEY (id),
  constraint an_vk_raw_responses_sync_run_id_fkey FOREIGN KEY (sync_run_id) REFERENCES an_vk_sync_runs(id) ON DELETE SET NULL
);
CREATE INDEX an_vk_raw_account_resource_time ON public.an_vk_raw_responses USING btree (account_id, resource, requested_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_ss_daily
create table an_vk_ss_daily (
  brand text not null,
  city text not null,
  stat_date date not null,
  leads_count integer default 0 not null,
  applications_count integer default 0 not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_ss_daily_pkey PRIMARY KEY (brand, city, stat_date)
);
CREATE INDEX an_vk_ss_daily_date ON public.an_vk_ss_daily USING btree (stat_date, brand, city);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_ss_sources
create table an_vk_ss_sources (
  brand text not null,
  city text not null,
  leads_sheet_url text not null,
  applications_sheet_url text not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_ss_sources_applications_sheet_url_check CHECK (char_length(applications_sheet_url) <= 2000),
  constraint an_vk_ss_sources_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_vk_ss_sources_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 120),
  constraint an_vk_ss_sources_leads_sheet_url_check CHECK (char_length(leads_sheet_url) <= 2000),
  constraint an_vk_ss_sources_pkey PRIMARY KEY (brand, city)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_sync_runs
create table an_vk_sync_runs (
  id bigint generated by default as identity not null,
  account_id bigint,
  resource text not null,
  started_at timestamp with time zone default now() not null,
  finished_at timestamp with time zone,
  status text not null,
  http_status integer,
  details text default ''::text not null,
  constraint an_vk_sync_runs_account_id_fkey FOREIGN KEY (account_id) REFERENCES an_vk_accounts(id) ON DELETE SET NULL,
  constraint an_vk_sync_runs_pkey PRIMARY KEY (id)
);
CREATE INDEX an_vk_sync_runs_account_time ON public.an_vk_sync_runs USING btree (account_id, started_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица an_vk_targetologists
create table an_vk_targetologists (
  brand text not null,
  city text not null,
  targetologist_name text not null,
  updated_at timestamp with time zone default now() not null,
  constraint an_vk_targetologists_brand_check CHECK (brand = ANY (ARRAY['Lady Stretch'::text, 'Lady Jump'::text])),
  constraint an_vk_targetologists_city_check CHECK (char_length(city) >= 1 AND char_length(city) <= 200),
  constraint an_vk_targetologists_pkey PRIMARY KEY (brand, city),
  constraint an_vk_targetologists_targetologist_name_check CHECK (char_length(targetologist_name) >= 1 AND char_length(targetologist_name) <= 300)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица app_about_settings
create table app_about_settings (
  format text not null,
  cover_photo_path text,
  first_studio_photos text[] default '{}'::text[] not null,
  second_studio_photos text[] default '{}'::text[] not null,
  community_photo_path text,
  visitors_count integer,
  group_trainings_count integer,
  visits_count integer,
  instagram_followers integer,
  instagram_posts jsonb default '[]'::jsonb not null,
  updated_at timestamp with time zone default now() not null,
  massage_photos text[] default '{}'::text[] not null,
  specialists_count integer,
  constraint app_about_settings_format_check CHECK (format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint app_about_settings_group_trainings_count_check CHECK (group_trainings_count IS NULL OR group_trainings_count > 0),
  constraint app_about_settings_instagram_followers_check CHECK (instagram_followers IS NULL OR instagram_followers > 0),
  constraint app_about_settings_instagram_posts_check CHECK (jsonb_typeof(instagram_posts) = 'array'::text),
  constraint app_about_settings_pkey PRIMARY KEY (format),
  constraint app_about_settings_specialists_count_check CHECK (specialists_count IS NULL OR specialists_count > 0),
  constraint app_about_settings_visitors_count_check CHECK (visitors_count IS NULL OR visitors_count > 0),
  constraint app_about_settings_visits_count_check CHECK (visits_count IS NULL OR visits_count > 0)
);
-- RLS: включена
create policy "app_about_settings read" on app_about_settings for select to anon, authenticated
  using (true);
create policy "app_about_settings write" on app_about_settings for all to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = app_about_settings.format AND is_trainer(auth.uid(), s.id))))
  with check (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = app_about_settings.format AND is_trainer(auth.uid(), s.id))));
CREATE TRIGGER app_about_settings_files_purge_aud AFTER DELETE OR UPDATE OF cover_photo_path, first_studio_photos, second_studio_photos, community_photo_path, massage_photos, instagram_posts ON app_about_settings FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('studio-photos', 'cover_photo_path', 'first_studio_photos', 'second_studio_photos', 'community_photo_path', 'massage_photos', 'instagram_posts');
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица app_activity_days
create table app_activity_days (
  user_id uuid not null,
  day date not null,
  app_format text not null,
  sessions integer default 1 not null,
  screens jsonb default '{}'::jsonb not null,
  first_at timestamp with time zone default now() not null,
  last_at timestamp with time zone default now() not null,
  constraint app_activity_days_app_format_check CHECK (app_format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint app_activity_days_pkey PRIMARY KEY (user_id, day, app_format),
  constraint app_activity_days_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX app_activity_days_day_idx ON public.app_activity_days USING btree (day, app_format);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица app_admin_links
create table app_admin_links (
  client_id uuid not null,
  trainer_id uuid not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint app_admin_links_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint app_admin_links_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint app_admin_links_pkey PRIMARY KEY (client_id),
  constraint app_admin_links_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX app_admin_links_trainer_idx ON public.app_admin_links USING btree (trainer_id);
-- RLS: включена
create policy "app_admin_links staff" on app_admin_links for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = app_admin_links.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = app_admin_links.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
CREATE TRIGGER app_admin_links_biu BEFORE INSERT OR UPDATE ON app_admin_links FOR EACH ROW EXECUTE FUNCTION app_admin_links_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица app_devices
create table app_devices (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  device_id text not null,
  app_format text not null,
  platform text,
  os_name text,
  os_version text,
  device_model text,
  browser text,
  browser_version text,
  app_version text,
  standalone boolean,
  push_permission text,
  push_subscribed boolean,
  locale text,
  device_language text,
  timezone text,
  screen text,
  dark_mode boolean,
  user_agent text,
  sessions_count integer default 1 not null,
  first_seen_at timestamp with time zone default now() not null,
  last_seen_at timestamp with time zone default now() not null,
  constraint app_devices_app_format_check CHECK (app_format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint app_devices_pkey PRIMARY KEY (id),
  constraint app_devices_platform_check CHECK (platform = ANY (ARRAY['ios'::text, 'android'::text, 'other'::text])),
  constraint app_devices_push_permission_check CHECK (push_permission = ANY (ARRAY['granted'::text, 'denied'::text, 'default'::text, 'unsupported'::text])),
  constraint app_devices_user_id_device_id_key UNIQUE (user_id, device_id),
  constraint app_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX app_devices_seen_idx ON public.app_devices USING btree (last_seen_at DESC);
CREATE INDEX app_devices_user_idx ON public.app_devices USING btree (user_id, last_seen_at DESC);
-- RLS: включена
CREATE TRIGGER app_devices_client_seen_aiu AFTER INSERT OR UPDATE OF last_seen_at ON app_devices FOR EACH ROW EXECUTE FUNCTION app_devices_client_seen();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица app_install_settings
create table app_install_settings (
  format text not null,
  app_name text,
  app_icon_path text,
  updated_at timestamp with time zone default now() not null,
  sign_in_closed boolean default false not null,
  constraint app_install_settings_app_name_check CHECK (app_name IS NULL OR char_length(app_name) >= 1 AND char_length(app_name) <= 30),
  constraint app_install_settings_format_check CHECK (format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint app_install_settings_pkey PRIMARY KEY (format)
);
-- RLS: включена
create policy "app_install_settings read" on app_install_settings for select to anon, authenticated
  using (true);
create policy "app_install_settings write" on app_install_settings for all to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = app_install_settings.format AND is_trainer(auth.uid(), s.id))))
  with check (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = app_install_settings.format AND is_trainer(auth.uid(), s.id))));
CREATE TRIGGER app_install_settings_icons_purge_aud AFTER DELETE OR UPDATE OF app_icon_path ON app_install_settings FOR EACH ROW EXECUTE FUNCTION app_icons_purge_aud();
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица app_trainer_links
create table app_trainer_links (
  client_id uuid not null,
  trainer_id uuid not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint app_trainer_links_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint app_trainer_links_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint app_trainer_links_pkey PRIMARY KEY (client_id),
  constraint app_trainer_links_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX app_trainer_links_trainer_idx ON public.app_trainer_links USING btree (trainer_id);
-- RLS: включена
create policy "app_trainer_links staff" on app_trainer_links for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = app_trainer_links.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = app_trainer_links.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
CREATE TRIGGER app_trainer_links_biu BEFORE INSERT OR UPDATE ON app_trainer_links FOR EACH ROW EXECUTE FUNCTION app_trainer_links_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица assistant_messages
create table assistant_messages (
  thread_id uuid not null,
  id text not null,
  role text not null,
  parts jsonb not null,
  tools text[] default '{}'::text[] not null,
  created_at timestamp with time zone default now() not null,
  constraint assistant_messages_pkey PRIMARY KEY (thread_id, id),
  constraint assistant_messages_role_check CHECK (role = ANY (ARRAY['user'::text, 'assistant'::text])),
  constraint assistant_messages_size_check CHECK (char_length(id) >= 1 AND char_length(id) <= 100 AND jsonb_typeof(parts) = 'array'::text AND octet_length(parts::text) <= 200000 AND cardinality(tools) <= 100),
  constraint assistant_messages_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES assistant_threads(id) ON DELETE CASCADE
);
CREATE INDEX assistant_messages_thread_idx ON public.assistant_messages USING btree (thread_id, created_at);
-- RLS: включена
create policy "assistant messages own" on assistant_messages for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM assistant_threads t
  WHERE t.id = assistant_messages.thread_id AND t.user_id = (( SELECT auth.uid() AS uid)))))
  with check ((EXISTS ( SELECT 1
   FROM assistant_threads t
  WHERE t.id = assistant_messages.thread_id AND t.user_id = (( SELECT auth.uid() AS uid)))));
CREATE TRIGGER assistant_messages_touch_thread_aiu AFTER INSERT OR UPDATE ON assistant_messages FOR EACH ROW EXECUTE FUNCTION assistant_messages_touch_thread();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица assistant_threads
create table assistant_threads (
  id uuid default gen_random_uuid() not null,
  user_id uuid default auth.uid() not null,
  studio_id uuid,
  title text default 'Новый чат'::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint assistant_threads_pkey PRIMARY KEY (id),
  constraint assistant_threads_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint assistant_threads_title_check CHECK (char_length(title) >= 1 AND char_length(title) <= 200),
  constraint assistant_threads_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX assistant_threads_one_per_user ON public.assistant_threads USING btree (user_id);
CREATE INDEX assistant_threads_user_idx ON public.assistant_threads USING btree (user_id, updated_at DESC);
-- RLS: включена
create policy "assistant threads own delete" on assistant_threads for delete to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)));
create policy "assistant threads own insert" on assistant_threads for insert to authenticated
  with check (user_id = (( SELECT auth.uid() AS uid)) AND ( SELECT is_staff(auth.uid()) AS is_staff));
create policy "assistant threads own select" on assistant_threads for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)));
create policy "assistant threads own update" on assistant_threads for update to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)))
  with check (user_id = (( SELECT auth.uid() AS uid)));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица body_diagnostics
create table body_diagnostics (
  id uuid default gen_random_uuid() not null,
  client_id uuid not null,
  entry_id uuid,
  studio_id uuid,
  trainer_id uuid,
  trainer_name text,
  diagnostic_date date not null,
  birth_date date,
  activity_level smallint,
  emotional_level smallint,
  emotional_comment text,
  directions text[] default '{}'::text[] not null,
  no_restrictions boolean default false not null,
  restrictions text[] default '{}'::text[] not null,
  restrictions_other text,
  goals text[] default '{}'::text[] not null,
  priority_today text,
  measure_skipped boolean default false not null,
  chest_cm numeric(5,1),
  waist_cm numeric(5,1),
  hips_cm numeric(5,1),
  weight_kg numeric(5,1),
  balance_test text,
  balance_comment text,
  forward_bend text,
  forward_bend_cm numeric(4,1),
  forward_bend_comment text,
  split_right_cm numeric(4,1),
  split_left_cm numeric(4,1),
  split_middle_cm numeric(4,1),
  photo_paths text[] default '{}'::text[] not null,
  stage smallint,
  rec_trainings text,
  rec_directions text[] default '{}'::text[] not null,
  rec_focus text,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint body_diagnostics_activity_level_check CHECK (activity_level >= 0 AND activity_level <= 10),
  constraint body_diagnostics_balance_comment_check CHECK (char_length(balance_comment) <= 2000),
  constraint body_diagnostics_balance_test_check CHECK (balance_test = ANY (ARRAY['Устойчиво'::text, 'Покачивания'::text, 'Риск падения'::text])),
  constraint body_diagnostics_chest_cm_check CHECK (chest_cm >= 30::numeric AND chest_cm <= 250::numeric),
  constraint body_diagnostics_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint body_diagnostics_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint body_diagnostics_emotional_comment_check CHECK (char_length(emotional_comment) <= 2000),
  constraint body_diagnostics_emotional_level_check CHECK (emotional_level >= 1 AND emotional_level <= 10),
  constraint body_diagnostics_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES schedule_entries(id) ON DELETE SET NULL,
  constraint body_diagnostics_forward_bend_check CHECK (forward_bend = ANY (ARRAY['Ладони на полу'::text, 'Пальцы касаются пола'::text, 'До пола не достаёт'::text])),
  constraint body_diagnostics_forward_bend_cm_check CHECK (forward_bend_cm >= 0::numeric AND forward_bend_cm <= 100::numeric),
  constraint body_diagnostics_forward_bend_comment_check CHECK (char_length(forward_bend_comment) <= 2000),
  constraint body_diagnostics_hips_cm_check CHECK (hips_cm >= 30::numeric AND hips_cm <= 250::numeric),
  constraint body_diagnostics_photo_paths_check CHECK (cardinality(photo_paths) <= 5),
  constraint body_diagnostics_pkey PRIMARY KEY (id),
  constraint body_diagnostics_priority_today_check CHECK (char_length(priority_today) <= 2000),
  constraint body_diagnostics_rec_focus_check CHECK (char_length(rec_focus) <= 3000),
  constraint body_diagnostics_rec_trainings_check CHECK (char_length(rec_trainings) <= 3000),
  constraint body_diagnostics_restrictions_other_check CHECK (char_length(restrictions_other) <= 2000),
  constraint body_diagnostics_split_left_cm_check CHECK (split_left_cm >= 0::numeric AND split_left_cm <= 100::numeric),
  constraint body_diagnostics_split_middle_cm_check CHECK (split_middle_cm >= 0::numeric AND split_middle_cm <= 100::numeric),
  constraint body_diagnostics_split_right_cm_check CHECK (split_right_cm >= 0::numeric AND split_right_cm <= 100::numeric),
  constraint body_diagnostics_stage_check CHECK (stage >= 1 AND stage <= 3),
  constraint body_diagnostics_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint body_diagnostics_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE SET NULL,
  constraint body_diagnostics_waist_cm_check CHECK (waist_cm >= 30::numeric AND waist_cm <= 250::numeric),
  constraint body_diagnostics_weight_kg_check CHECK (weight_kg >= 25::numeric AND weight_kg <= 300::numeric)
);
CREATE INDEX body_diagnostics_client_idx ON public.body_diagnostics USING btree (client_id, diagnostic_date);
CREATE UNIQUE INDEX body_diagnostics_entry_client_uidx ON public.body_diagnostics USING btree (entry_id, client_id) WHERE (entry_id IS NOT NULL);
-- RLS: включена
create policy "body_diagnostics staff read" on body_diagnostics for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = body_diagnostics.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
CREATE TRIGGER body_diagnostics_files_purge_aud AFTER DELETE OR UPDATE OF photo_paths ON body_diagnostics FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('body-diagnostics', 'photo_paths');
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица bookings
create table bookings (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  session_id uuid not null,
  user_id uuid not null,
  status booking_status default 'booked'::booking_status not null,
  created_at timestamp with time zone default now() not null,
  constraint bookings_pkey PRIMARY KEY (id),
  constraint bookings_session_id_fkey FOREIGN KEY (session_id) REFERENCES class_sessions(id) ON DELETE CASCADE,
  constraint bookings_session_id_user_id_key UNIQUE (session_id, user_id),
  constraint bookings_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint bookings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX bookings_session_idx ON public.bookings USING btree (session_id);
CREATE INDEX bookings_studio_idx ON public.bookings USING btree (studio_id);
CREATE INDEX bookings_user_idx ON public.bookings USING btree (user_id);
-- RLS: включена
create policy "bookings self insert" on bookings for insert to authenticated
  with check (user_id = auth.uid() AND studio_id = current_studio_id(auth.uid()));
create policy "bookings self or trainer delete" on bookings for delete to authenticated
  using (user_id = auth.uid() OR is_trainer(auth.uid(), studio_id));
create policy "bookings self or trainer select" on bookings for select to authenticated
  using (user_id = auth.uid() OR is_trainer(auth.uid(), studio_id));
create policy "bookings self or trainer update" on bookings for update to authenticated
  using (user_id = auth.uid() OR is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица bookings_log
create table bookings_log (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  booking_id uuid,
  entry_id uuid,
  user_id uuid,
  client_first_name text,
  client_last_name text,
  client_full_name text,
  client_phone text,
  client_email text,
  workout_id uuid,
  workout_name text,
  workout_type text,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  status text not null,
  booked_at timestamp with time zone default now() not null,
  cancelled_at timestamp with time zone,
  completed_at timestamp with time zone,
  updated_at timestamp with time zone default now() not null,
  met_value numeric(4,2),
  weight_at_time numeric(5,1),
  duration_min integer,
  calories integer,
  cancel_reason text,
  cancelled_lead_minutes integer,
  client_id uuid,
  no_show_excused boolean,
  no_show_comment text,
  cancelled_by uuid,
  cancelled_by_kind text,
  constraint bookings_log_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES schedule_bookings(id) ON DELETE SET NULL,
  constraint bookings_log_booking_id_key UNIQUE (booking_id),
  constraint bookings_log_cancelled_by_kind_check CHECK (cancelled_by_kind IS NULL OR (cancelled_by_kind = ANY (ARRAY['client'::text, 'admin'::text]))),
  constraint bookings_log_pkey PRIMARY KEY (id),
  constraint bookings_log_status_check CHECK (status = ANY (ARRAY['booked'::text, 'waitlist'::text, 'attended'::text, 'no_show'::text, 'cancelled'::text, 'completed'::text, 'rejected'::text])) NOT VALID,
  constraint bookings_log_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX bookings_log_client_idx ON public.bookings_log USING btree (client_id);
CREATE INDEX bookings_log_entry_idx ON public.bookings_log USING btree (entry_id);
CREATE INDEX bookings_log_starts_idx ON public.bookings_log USING btree (starts_at);
CREATE INDEX bookings_log_status_idx ON public.bookings_log USING btree (status);
CREATE INDEX bookings_log_studio_attended_idx ON public.bookings_log USING btree (studio_id, starts_at) INCLUDE (client_id, user_id, entry_id) WHERE (status = 'attended'::text);
CREATE INDEX bookings_log_studio_idx ON public.bookings_log USING btree (studio_id);
CREATE INDEX bookings_log_studio_starts_idx ON public.bookings_log USING btree (studio_id, starts_at DESC);
CREATE INDEX bookings_log_user_idx ON public.bookings_log USING btree (user_id);
-- RLS: включена
create policy "bookings_log home studio read" on bookings_log for select to authenticated
  using (client_id IS NOT NULL AND (EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = bookings_log.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
create policy "bookings_log self read" on bookings_log for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)));
create policy "bookings_log trainer read" on bookings_log for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER bookings_log_cancelled_by_biu BEFORE INSERT OR UPDATE ON bookings_log FOR EACH ROW EXECUTE FUNCTION bookings_log_cancelled_by_biu();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Вью bookings_log_full
-- настройки: security_invoker=true
create view bookings_log_full as
 SELECT bl.id::text AS id,
    bl.studio_id,
    bl.booking_id,
    bl.entry_id,
    bl.user_id,
    bl.client_first_name,
    bl.client_last_name,
    bl.client_full_name,
    bl.client_phone,
    bl.client_email,
    bl.workout_name,
    bl.workout_type,
    bl.starts_at,
    bl.ends_at,
    bl.status,
    bl.booked_at,
    bl.cancelled_at,
    bl.completed_at,
    bl.cancel_reason,
    bl.cancelled_lead_minutes,
    bl.met_value,
    bl.weight_at_time,
    bl.duration_min,
    bl.calories,
    concat_ws(' '::text, bl.client_full_name, bl.client_first_name, bl.client_last_name, bl.client_phone, bl.client_email, bl.workout_name) AS search_text,
    bl.cancelled_by_kind
   FROM bookings_log bl
UNION ALL
 SELECT 'schedule-booking-'::text || sb.id::text AS id,
    sb.studio_id,
    sb.id AS booking_id,
    sb.entry_id,
    sb.user_id,
    c.first_name AS client_first_name,
    c.last_name AS client_last_name,
    COALESCE(c.full_name, NULLIF(TRIM(BOTH FROM concat_ws(' '::text, c.first_name, c.last_name)), ''::text)) AS client_full_name,
    c.phone AS client_phone,
    c.email AS client_email,
    w.name AS workout_name,
    w.type AS workout_type,
    se.starts_at,
    se.ends_at,
    sb.status::text AS status,
    sb.created_at AS booked_at,
    sb.cancelled_at,
    NULL::timestamp with time zone AS completed_at,
    sb.cancel_reason,
    sb.cancelled_lead_minutes,
    NULL::numeric(4,2) AS met_value,
    NULL::numeric(5,1) AS weight_at_time,
    NULL::integer AS duration_min,
    NULL::integer AS calories,
    concat_ws(' '::text, COALESCE(c.full_name, NULLIF(TRIM(BOTH FROM concat_ws(' '::text, c.first_name, c.last_name)), ''::text)), c.first_name, c.last_name, c.phone, c.email, w.name) AS search_text,
    sb.cancelled_by_kind
   FROM schedule_bookings sb
     JOIN schedule_entries se ON se.id = sb.entry_id
     LEFT JOIN workouts w ON w.id = se.workout_id
     LEFT JOIN clients c ON c.user_id = sb.user_id AND c.studio_id = sb.studio_id
  WHERE NOT (EXISTS ( SELECT 1
           FROM bookings_log bl2
          WHERE bl2.booking_id = sb.id));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица cal_attendees
create table cal_attendees (
  event_id uuid not null,
  user_id uuid not null,
  response text default 'pending'::text not null,
  responded_at timestamp with time zone,
  reminders integer[],
  added_at timestamp with time zone default now() not null,
  constraint cal_attendees_event_id_fkey FOREIGN KEY (event_id) REFERENCES cal_events(id) ON DELETE CASCADE,
  constraint cal_attendees_pkey PRIMARY KEY (event_id, user_id),
  constraint cal_attendees_response_check CHECK (response = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'maybe'::text])),
  constraint cal_attendees_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX cal_attendees_user_idx ON public.cal_attendees USING btree (user_id, response);
-- RLS: включена
CREATE TRIGGER cal_google_mark_attendee_aiud AFTER INSERT OR DELETE OR UPDATE ON cal_attendees FOR EACH ROW EXECUTE FUNCTION cal_google_mark_attendee();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_calendar_access
create table cal_calendar_access (
  id uuid default gen_random_uuid() not null,
  calendar_id uuid not null,
  subject text not null,
  unit_id uuid,
  unit_scope text default 'all'::text not null,
  with_subunits boolean default true not null,
  user_id uuid,
  project_id uuid,
  level text default 'view'::text not null,
  constraint cal_calendar_access_calendar_id_fkey FOREIGN KEY (calendar_id) REFERENCES cal_calendars(id) ON DELETE CASCADE,
  constraint cal_calendar_access_level_check CHECK (level = ANY (ARRAY['view'::text, 'edit'::text, 'manage'::text])),
  constraint cal_calendar_access_pkey PRIMARY KEY (id),
  constraint cal_calendar_access_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE CASCADE,
  constraint cal_calendar_access_subject_check CHECK (subject = ANY (ARRAY['all'::text, 'unit'::text, 'user'::text, 'project'::text])),
  constraint cal_calendar_access_target_check CHECK (subject = 'all'::text AND unit_id IS NULL AND user_id IS NULL AND project_id IS NULL OR subject = 'unit'::text AND unit_id IS NOT NULL AND user_id IS NULL AND project_id IS NULL OR subject = 'user'::text AND user_id IS NOT NULL AND unit_id IS NULL AND project_id IS NULL OR subject = 'project'::text AND project_id IS NOT NULL AND unit_id IS NULL AND user_id IS NULL),
  constraint cal_calendar_access_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint cal_calendar_access_unit_scope_check CHECK (unit_scope = ANY (ARRAY['all'::text, 'heads'::text])),
  constraint cal_calendar_access_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX cal_calendar_access_cal_idx ON public.cal_calendar_access USING btree (calendar_id);
CREATE INDEX cal_calendar_access_user_idx ON public.cal_calendar_access USING btree (user_id) WHERE (user_id IS NOT NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_calendars
create table cal_calendars (
  id uuid default gen_random_uuid() not null,
  kind text not null,
  owner_id uuid,
  name text not null,
  color text default 'blue'::text not null,
  description text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint cal_calendars_color_check CHECK ((color = ANY (palette_colors())) OR (color = ANY (ARRAY['amber'::text, 'violet'::text]))),
  constraint cal_calendars_description_check CHECK (description IS NULL OR char_length(description) <= 500),
  constraint cal_calendars_kind_check CHECK (kind = ANY (ARRAY['personal'::text, 'shared'::text])),
  constraint cal_calendars_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 80),
  constraint cal_calendars_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint cal_calendars_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX cal_calendars_personal_uidx ON public.cal_calendars USING btree (owner_id) WHERE (kind = 'personal'::text);
-- RLS: включена
CREATE TRIGGER cal_calendars_orphan_au AFTER UPDATE OF owner_id ON cal_calendars FOR EACH ROW EXECUTE FUNCTION cal_calendars_orphan_au();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_events
create table cal_events (
  id uuid default gen_random_uuid() not null,
  calendar_id uuid not null,
  title text not null,
  description text,
  location text,
  all_day boolean default false not null,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  tz text default 'Europe/Moscow'::text not null,
  rrule jsonb,
  exdates timestamp with time zone[] default '{}'::timestamp with time zone[] not null,
  series_id uuid,
  original_start timestamp with time zone,
  video boolean default false not null,
  reminders integer[] default '{15}'::integer[] not null,
  organizer_id uuid,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  color text,
  call_room_id text,
  call_room_link text,
  call_provider text default 'meet'::text not null,
  zoom_user_id uuid,
  telemost_user_id uuid,
  constraint cal_events_calendar_id_fkey FOREIGN KEY (calendar_id) REFERENCES cal_calendars(id) ON DELETE CASCADE,
  constraint cal_events_call_provider_check CHECK (call_provider = ANY (ARRAY['meet'::text, 'zoom'::text, 'telemost'::text])),
  constraint cal_events_call_room_check CHECK ((call_room_id IS NULL) = (call_room_link IS NULL) AND (call_room_link IS NULL OR char_length(call_room_link) <= 1000)),
  constraint cal_events_color_check CHECK (color IS NULL OR (color = ANY (cal_event_colors()))),
  constraint cal_events_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint cal_events_description_check CHECK (description IS NULL OR char_length(description) <= 20000),
  constraint cal_events_location_check CHECK (location IS NULL OR char_length(location) <= 300),
  constraint cal_events_organizer_id_fkey FOREIGN KEY (organizer_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint cal_events_pkey PRIMARY KEY (id),
  constraint cal_events_series_check CHECK (series_id IS NULL OR rrule IS NULL AND original_start IS NOT NULL),
  constraint cal_events_series_id_fkey FOREIGN KEY (series_id) REFERENCES cal_events(id) ON DELETE CASCADE,
  constraint cal_events_time_check CHECK (ends_at >= starts_at AND (ends_at - starts_at) <= '366 days'::interval),
  constraint cal_events_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)
);
CREATE INDEX cal_events_cal_idx ON public.cal_events USING btree (calendar_id, starts_at);
CREATE INDEX cal_events_recurring_idx ON public.cal_events USING btree (calendar_id) WHERE (rrule IS NOT NULL);
CREATE INDEX cal_events_series_idx ON public.cal_events USING btree (series_id) WHERE (series_id IS NOT NULL);
CREATE INDEX cal_events_single_ends_idx ON public.cal_events USING btree (ends_at) WHERE (rrule IS NULL);
CREATE INDEX cal_events_starts_idx ON public.cal_events USING btree (starts_at);
-- RLS: включена
CREATE TRIGGER cal_events_chat_cards_au AFTER UPDATE OF title ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_events_chat_cards();
CREATE TRIGGER cal_events_chat_cards_bd BEFORE DELETE ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_events_chat_cards();
CREATE TRIGGER cal_events_cleanup_ad AFTER DELETE ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_events_cleanup_ad();
CREATE TRIGGER cal_events_telemost_aiu AFTER INSERT OR UPDATE ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_events_telemost();
CREATE TRIGGER cal_events_zoom_aiu AFTER INSERT OR UPDATE ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_events_zoom();
CREATE TRIGGER cal_google_mark_event_aiud AFTER INSERT OR DELETE OR UPDATE ON cal_events FOR EACH ROW EXECUTE FUNCTION cal_google_mark_event();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_google_accounts
create table cal_google_accounts (
  user_id uuid not null,
  google_email text,
  token_cipher text not null,
  import_enabled boolean default true not null,
  import_calendar_ids text[] default '{}'::text[] not null,
  export_enabled boolean default true not null,
  export_target text default 'own'::text not null,
  export_personal boolean default true not null,
  export_invites boolean default true not null,
  export_shared uuid[] default '{}'::uuid[] not null,
  google_calendars jsonb default '[]'::jsonb not null,
  own_calendar_id text,
  status text default 'ok'::text not null,
  last_error text,
  last_import_at timestamp with time zone,
  last_export_at timestamp with time zone,
  import_due_at timestamp with time zone default now() not null,
  export_dirty_at timestamp with time zone default now(),
  export_retry_at timestamp with time zone,
  export_checked_at timestamp with time zone,
  connected_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  sync_lease_until timestamp with time zone,
  constraint cal_google_accounts_export_target_check CHECK (export_target = ANY (ARRAY['own'::text, 'primary'::text])),
  constraint cal_google_accounts_last_error_check CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  constraint cal_google_accounts_pkey PRIMARY KEY (user_id),
  constraint cal_google_accounts_status_check CHECK (status = ANY (ARRAY['ok'::text, 'error'::text, 'revoked'::text])),
  constraint cal_google_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX cal_google_accounts_dirty_idx ON public.cal_google_accounts USING btree (export_dirty_at) WHERE (export_dirty_at IS NOT NULL);
CREATE INDEX cal_google_accounts_import_idx ON public.cal_google_accounts USING btree (import_due_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_google_events
create table cal_google_events (
  user_id uuid not null,
  gcal_id text not null,
  gevent_id text not null,
  title text default ''::text not null,
  description text,
  location text,
  all_day boolean default false not null,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  day_from date,
  day_to date,
  html_link text,
  meet_link text,
  constraint cal_google_events_pkey PRIMARY KEY (user_id, gcal_id, gevent_id),
  constraint cal_google_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES cal_google_accounts(user_id) ON DELETE CASCADE
);
CREATE INDEX cal_google_events_range_idx ON public.cal_google_events USING btree (user_id, starts_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_google_links
create table cal_google_links (
  user_id uuid not null,
  event_id uuid not null,
  gcal_id text not null,
  gevent_id text not null,
  hash text not null,
  synced_at timestamp with time zone default now() not null,
  constraint cal_google_links_pkey PRIMARY KEY (user_id, event_id),
  constraint cal_google_links_user_id_fkey FOREIGN KEY (user_id) REFERENCES cal_google_accounts(user_id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_google_oauth_states
create table cal_google_oauth_states (
  state_hash text not null,
  user_id uuid not null,
  expires_at timestamp with time zone not null,
  constraint cal_google_oauth_states_pkey PRIMARY KEY (state_hash),
  constraint cal_google_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_reminder_log
create table cal_reminder_log (
  event_id uuid not null,
  occ_start timestamp with time zone not null,
  user_id uuid not null,
  minutes integer not null,
  sent_at timestamp with time zone default now() not null,
  constraint cal_reminder_log_event_id_fkey FOREIGN KEY (event_id) REFERENCES cal_events(id) ON DELETE CASCADE,
  constraint cal_reminder_log_pkey PRIMARY KEY (event_id, occ_start, user_id, minutes),
  constraint cal_reminder_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX cal_reminder_log_sent_idx ON public.cal_reminder_log USING btree (sent_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_telemost_accounts
create table cal_telemost_accounts (
  user_id uuid not null,
  yandex_user_id text,
  yandex_login text,
  token_cipher text not null,
  access_cipher text not null,
  access_until timestamp with time zone not null,
  refresh_at timestamp with time zone not null,
  token_lease_until timestamp with time zone,
  status text default 'ok'::text not null,
  last_error text,
  connected_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint cal_telemost_accounts_last_error_check CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  constraint cal_telemost_accounts_pkey PRIMARY KEY (user_id),
  constraint cal_telemost_accounts_status_check CHECK (status = ANY (ARRAY['ok'::text, 'revoked'::text])),
  constraint cal_telemost_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_telemost_meetings
create table cal_telemost_meetings (
  event_id uuid not null,
  user_id uuid not null,
  meeting_id text,
  join_url text,
  lease_until timestamp with time zone,
  retry_at timestamp with time zone,
  attempts integer default 0 not null,
  last_error text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint cal_telemost_meetings_event_id_fkey FOREIGN KEY (event_id) REFERENCES cal_events(id) ON DELETE CASCADE,
  constraint cal_telemost_meetings_join_url_check CHECK (join_url IS NULL OR char_length(join_url) <= 1000),
  constraint cal_telemost_meetings_last_error_check CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  constraint cal_telemost_meetings_pkey PRIMARY KEY (event_id)
);
CREATE INDEX cal_telemost_meetings_user_idx ON public.cal_telemost_meetings USING btree (user_id);
CREATE INDEX cal_telemost_meetings_wait_idx ON public.cal_telemost_meetings USING btree (created_at) WHERE (join_url IS NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_telemost_oauth_states
create table cal_telemost_oauth_states (
  state_hash text not null,
  user_id uuid not null,
  popup boolean default false not null,
  expires_at timestamp with time zone not null,
  constraint cal_telemost_oauth_states_pkey PRIMARY KEY (state_hash),
  constraint cal_telemost_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_zoom_accounts
create table cal_zoom_accounts (
  user_id uuid not null,
  zoom_user_id text,
  zoom_email text,
  token_cipher text not null,
  access_cipher text,
  access_until timestamp with time zone,
  token_lease_until timestamp with time zone,
  status text default 'ok'::text not null,
  last_error text,
  connected_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint cal_zoom_accounts_last_error_check CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  constraint cal_zoom_accounts_pkey PRIMARY KEY (user_id),
  constraint cal_zoom_accounts_status_check CHECK (status = ANY (ARRAY['ok'::text, 'revoked'::text])),
  constraint cal_zoom_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_zoom_meetings
create table cal_zoom_meetings (
  event_id uuid not null,
  user_id uuid not null,
  meeting_id text,
  join_url text,
  dirty_at timestamp with time zone,
  lease_until timestamp with time zone,
  retry_at timestamp with time zone,
  attempts integer default 0 not null,
  last_error text,
  updated_at timestamp with time zone default now() not null,
  constraint cal_zoom_meetings_event_id_fkey FOREIGN KEY (event_id) REFERENCES cal_events(id) ON DELETE CASCADE,
  constraint cal_zoom_meetings_join_url_check CHECK (join_url IS NULL OR char_length(join_url) <= 1000),
  constraint cal_zoom_meetings_last_error_check CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  constraint cal_zoom_meetings_pkey PRIMARY KEY (event_id)
);
CREATE INDEX cal_zoom_meetings_dirty_idx ON public.cal_zoom_meetings USING btree (dirty_at) WHERE (dirty_at IS NOT NULL);
CREATE INDEX cal_zoom_meetings_user_idx ON public.cal_zoom_meetings USING btree (user_id);
-- RLS: включена
CREATE TRIGGER cal_zoom_meetings_purge_ad AFTER DELETE ON cal_zoom_meetings FOR EACH ROW EXECUTE FUNCTION cal_zoom_meetings_purge();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_zoom_oauth_states
create table cal_zoom_oauth_states (
  state_hash text not null,
  user_id uuid not null,
  popup boolean default false not null,
  expires_at timestamp with time zone not null,
  constraint cal_zoom_oauth_states_pkey PRIMARY KEY (state_hash),
  constraint cal_zoom_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cal_zoom_purge
create table cal_zoom_purge (
  id bigint generated always as identity not null,
  user_id uuid not null,
  meeting_id text not null,
  queued_at timestamp with time zone default now() not null,
  lease_until timestamp with time zone,
  retry_at timestamp with time zone,
  attempts integer default 0 not null,
  constraint cal_zoom_purge_pkey PRIMARY KEY (id),
  constraint cal_zoom_purge_user_id_fkey FOREIGN KEY (user_id) REFERENCES cal_zoom_accounts(user_id) ON DELETE CASCADE,
  constraint cal_zoom_purge_user_id_meeting_id_key UNIQUE (user_id, meeting_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица cash_operations
create table cash_operations (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  user_id uuid,
  kind text not null,
  category text not null,
  amount numeric(12,2) not null,
  comment text not null,
  occurred_at timestamp with time zone default now() not null,
  created_at timestamp with time zone default now() not null,
  constraint cash_operations_amount_check CHECK (amount >= 0::numeric),
  constraint cash_operations_kind_check CHECK (kind = ANY (ARRAY['income'::text, 'expense'::text])),
  constraint cash_operations_pkey PRIMARY KEY (id),
  constraint cash_operations_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint cash_operations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX cash_operations_studio_occurred_idx ON public.cash_operations USING btree (studio_id, occurred_at DESC);
CREATE INDEX cash_operations_studio_totals_idx ON public.cash_operations USING btree (studio_id) INCLUDE (kind, amount);
-- RLS: включена
create policy "cash_operations studio select" on cash_operations for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
create policy "cash_operations trainer write" on cash_operations for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью cash_totals
-- настройки: security_invoker=true
create view cash_totals as
 SELECT studio_id,
    COALESCE(sum(amount) FILTER (WHERE kind = 'income'::text), 0::numeric) AS income,
    COALESCE(sum(amount) FILTER (WHERE kind = 'expense'::text), 0::numeric) AS expense
   FROM cash_operations
  GROUP BY studio_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица chat_bot_messages
create table chat_bot_messages (
  account_id uuid not null,
  external_message_id text not null,
  message_id uuid not null,
  direction text not null,
  part integer default 0 not null,
  ext_kind text default 'text'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint chat_bot_messages_account_id_fkey FOREIGN KEY (account_id) REFERENCES messenger_accounts(id) ON DELETE CASCADE,
  constraint chat_bot_messages_direction_check CHECK (direction = ANY (ARRAY['in'::text, 'out'::text])),
  constraint chat_bot_messages_ext_kind_check CHECK (ext_kind = ANY (ARRAY['text'::text, 'caption'::text, 'media'::text])),
  constraint chat_bot_messages_external_message_id_check CHECK (char_length(external_message_id) >= 1 AND char_length(external_message_id) <= 200),
  constraint chat_bot_messages_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_bot_messages_pkey PRIMARY KEY (account_id, external_message_id)
);
CREATE INDEX chat_bot_messages_message_idx ON public.chat_bot_messages USING btree (message_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_bot_outbox
create table chat_bot_outbox (
  id bigint generated always as identity not null,
  account_id uuid not null,
  message_id uuid,
  action text not null,
  payload jsonb default '{}'::jsonb not null,
  silent boolean default false not null,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  next_at timestamp with time zone default now() not null,
  claimed_at timestamp with time zone,
  lease_until timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  done_at timestamp with time zone,
  constraint chat_bot_outbox_account_id_fkey FOREIGN KEY (account_id) REFERENCES messenger_accounts(id) ON DELETE CASCADE,
  constraint chat_bot_outbox_action_check CHECK (action = ANY (ARRAY['send'::text, 'edit'::text, 'delete'::text, 'notice'::text])),
  constraint chat_bot_outbox_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_bot_outbox_pkey PRIMARY KEY (id),
  constraint chat_bot_outbox_status_check CHECK (status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text]))
);
CREATE INDEX chat_bot_outbox_account_idx ON public.chat_bot_outbox USING btree (account_id);
CREATE INDEX chat_bot_outbox_due_idx ON public.chat_bot_outbox USING btree (next_at, id) WHERE (status = 'pending'::text);
CREATE INDEX chat_bot_outbox_message_idx ON public.chat_bot_outbox USING btree (message_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_bot_pending
create table chat_bot_pending (
  id bigint generated always as identity not null,
  account_id uuid not null,
  external_message_id text not null,
  payload jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint chat_bot_pending_account_id_external_message_id_key UNIQUE (account_id, external_message_id),
  constraint chat_bot_pending_account_id_fkey FOREIGN KEY (account_id) REFERENCES messenger_accounts(id) ON DELETE CASCADE,
  constraint chat_bot_pending_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_bots
create table chat_bots (
  chat_id uuid not null,
  messenger text not null,
  bot_id uuid not null,
  added_by uuid,
  added_at timestamp with time zone default now() not null,
  constraint chat_bots_added_by_fkey FOREIGN KEY (added_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_bots_bot_fkey FOREIGN KEY (bot_id, messenger) REFERENCES messenger_bots(id, messenger) ON DELETE CASCADE,
  constraint chat_bots_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_bots_pkey PRIMARY KEY (chat_id, messenger)
);
CREATE INDEX chat_bots_bot_idx ON public.chat_bots USING btree (bot_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_call_members
create table chat_call_members (
  call_id uuid not null,
  user_id uuid not null,
  state text not null,
  joined_at timestamp with time zone,
  left_at timestamp with time zone,
  seen_at timestamp with time zone,
  updated_at timestamp with time zone default now() not null,
  constraint chat_call_members_call_id_fkey FOREIGN KEY (call_id) REFERENCES chat_calls(id) ON DELETE CASCADE,
  constraint chat_call_members_pkey PRIMARY KEY (call_id, user_id),
  constraint chat_call_members_state_check CHECK (state = ANY (ARRAY['ringing'::text, 'joined'::text, 'left'::text, 'declined'::text, 'missed'::text])),
  constraint chat_call_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX chat_call_members_user_idx ON public.chat_call_members USING btree (user_id) WHERE (state = ANY (ARRAY['ringing'::text, 'joined'::text]));
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_call_room_purge
create table chat_call_room_purge (
  call_id uuid not null,
  room_id text not null,
  queued_at timestamp with time zone default now() not null,
  constraint chat_call_room_purge_pkey PRIMARY KEY (call_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_calls
create table chat_calls (
  id uuid default gen_random_uuid() not null,
  chat_id uuid not null,
  started_by uuid,
  created_at timestamp with time zone default now() not null,
  room_id text,
  room_link text,
  rang_at timestamp with time zone,
  answered_at timestamp with time zone,
  ended_at timestamp with time zone,
  end_reason text,
  room_deleted_at timestamp with time zone,
  message_seq bigint,
  error text,
  ring_pushed_at timestamp with time zone,
  constraint chat_calls_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_calls_end_reason_check CHECK (end_reason = ANY (ARRAY['finished'::text, 'missed'::text, 'declined'::text, 'cancelled'::text, 'failed'::text])),
  constraint chat_calls_error_check CHECK (error IS NULL OR char_length(error) <= 500),
  constraint chat_calls_pkey PRIMARY KEY (id),
  constraint chat_calls_started_by_fkey FOREIGN KEY (started_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX chat_calls_live_uidx ON public.chat_calls USING btree (chat_id) WHERE (ended_at IS NULL);
CREATE INDEX chat_calls_sweep_idx ON public.chat_calls USING btree (created_at) WHERE ((ended_at IS NULL) OR (room_deleted_at IS NULL));
-- RLS: включена
CREATE TRIGGER chat_calls_room_bd BEFORE DELETE ON chat_calls FOR EACH ROW EXECUTE FUNCTION chat_calls_room_bd();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_chats
create table chat_chats (
  id uuid default gen_random_uuid() not null,
  kind text not null,
  title text,
  description text,
  direct_key text,
  settings jsonb default '{}'::jsonb not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  last_seq bigint default 0 not null,
  last_message_at timestamp with time zone,
  last_message jsonb,
  parent_id uuid,
  constraint chat_chats_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_chats_description_check CHECK (description IS NULL OR char_length(description) <= 1000),
  constraint chat_chats_direct_key_key UNIQUE (direct_key),
  constraint chat_chats_kind_check CHECK (kind = ANY (ARRAY['direct'::text, 'group'::text, 'self'::text, 'project'::text, 'topic'::text])),
  constraint chat_chats_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_chats_pkey PRIMARY KEY (id),
  constraint chat_chats_title_check CHECK (title IS NULL OR char_length(title) >= 1 AND char_length(title) <= 100),
  constraint chat_chats_topic_parent_check CHECK ((kind = 'topic'::text) = (parent_id IS NOT NULL))
);
CREATE INDEX chat_chats_parent_idx ON public.chat_chats USING btree (parent_id) WHERE (parent_id IS NOT NULL);
-- RLS: включена
CREATE TRIGGER chat_chats_channel_biu BEFORE INSERT OR UPDATE OF settings ON chat_chats FOR EACH ROW EXECUTE FUNCTION chat_chats_channel_biu();
CREATE TRIGGER chat_chats_cleanup_ad AFTER DELETE ON chat_chats FOR EACH ROW EXECUTE FUNCTION chat_chats_cleanup_ad();
CREATE TRIGGER chat_chats_photo_au AFTER UPDATE OF settings ON chat_chats FOR EACH ROW EXECUTE FUNCTION chat_chats_photo_au();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_folders
create table chat_folders (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  title text not null,
  sort_order integer default 0 not null,
  chat_ids uuid[] default '{}'::uuid[] not null,
  created_at timestamp with time zone default now() not null,
  color text,
  icon text,
  constraint chat_folders_color_check CHECK (color IS NULL OR (color = ANY (palette_colors()))),
  constraint chat_folders_icon_check CHECK (icon IS NULL OR icon ~ '^[a-z0-9-]{1,32}$'::text),
  constraint chat_folders_pkey PRIMARY KEY (id),
  constraint chat_folders_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 40),
  constraint chat_folders_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX chat_folders_user_idx ON public.chat_folders USING btree (user_id, sort_order);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_member_sources
create table chat_member_sources (
  id uuid default gen_random_uuid() not null,
  chat_id uuid not null,
  kind text not null,
  unit_id uuid,
  scope text default 'all'::text not null,
  with_subunits boolean default true not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint chat_member_sources_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_member_sources_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_member_sources_kind_check CHECK (kind = ANY (ARRAY['all'::text, 'unit'::text])),
  constraint chat_member_sources_pkey PRIMARY KEY (id),
  constraint chat_member_sources_scope_check CHECK (scope = ANY (ARRAY['all'::text, 'heads'::text])),
  constraint chat_member_sources_unit_check CHECK ((kind = 'unit'::text) = (unit_id IS NOT NULL)),
  constraint chat_member_sources_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE CASCADE
);
CREATE INDEX chat_member_sources_chat_idx ON public.chat_member_sources USING btree (chat_id);
CREATE INDEX chat_member_sources_unit_idx ON public.chat_member_sources USING btree (unit_id) WHERE (unit_id IS NOT NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_members
create table chat_members (
  chat_id uuid not null,
  user_id uuid not null,
  role text default 'member'::text not null,
  joined_at timestamp with time zone default now() not null,
  joined_seq bigint default 0 not null,
  last_read_seq bigint default 0 not null,
  notify text default 'all'::text not null,
  muted_until timestamp with time zone,
  pinned_at timestamp with time zone,
  source text default 'manual'::text not null,
  constraint chat_members_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_members_notify_check CHECK (notify = ANY (ARRAY['all'::text, 'mentions'::text, 'none'::text])),
  constraint chat_members_pkey PRIMARY KEY (chat_id, user_id),
  constraint chat_members_role_check CHECK (role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text])),
  constraint chat_members_source_check CHECK (source = ANY (ARRAY['manual'::text, 'auto'::text])),
  constraint chat_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX chat_members_user_idx ON public.chat_members USING btree (user_id);
-- RLS: включена
CREATE TRIGGER chat_members_auto_bd BEFORE DELETE ON chat_members FOR EACH ROW EXECUTE FUNCTION chat_members_auto_bd();
CREATE TRIGGER chat_members_bot_ai AFTER INSERT ON chat_members FOR EACH ROW EXECUTE FUNCTION chat_members_bot_ai();
CREATE TRIGGER chat_members_topics_sync_aiud AFTER INSERT OR DELETE OR UPDATE OF role ON chat_members FOR EACH ROW EXECUTE FUNCTION chat_members_topics_sync();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_message_acks
create table chat_message_acks (
  message_id uuid not null,
  user_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint chat_message_acks_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_message_acks_pkey PRIMARY KEY (message_id, user_id),
  constraint chat_message_acks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_messages
create table chat_messages (
  id uuid default gen_random_uuid() not null,
  chat_id uuid not null,
  seq bigint not null,
  author_id uuid,
  kind text default 'text'::text not null,
  content jsonb,
  body_text text default ''::text not null,
  search tsvector,
  reply_to_seq bigint,
  forward jsonb,
  mentions uuid[] default '{}'::uuid[] not null,
  mention_all boolean default false not null,
  attachments jsonb default '[]'::jsonb not null,
  client_id uuid,
  created_at timestamp with time zone default now() not null,
  edited_at timestamp with time zone,
  deleted_at timestamp with time zone,
  ack_required boolean default false not null,
  ack_reminded_at timestamp with time zone,
  via text,
  cal_event_id uuid,
  cal_event_card jsonb,
  constraint chat_messages_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_messages_chat_id_seq_key UNIQUE (chat_id, seq),
  constraint chat_messages_kind_check CHECK (kind = ANY (ARRAY['text'::text, 'system'::text])),
  constraint chat_messages_lengths_check CHECK (char_length(body_text) <= 10000 AND jsonb_typeof(attachments) = 'array'::text AND jsonb_array_length(attachments) <= 20),
  constraint chat_messages_pkey PRIMARY KEY (id),
  constraint chat_messages_via_check CHECK (via IS NULL OR (via = ANY (ARRAY['telegram'::text, 'max'::text])))
);
CREATE INDEX chat_messages_attachments_idx ON public.chat_messages USING gin (attachments jsonb_path_ops);
CREATE INDEX chat_messages_cal_event_idx ON public.chat_messages USING btree (cal_event_id) WHERE (cal_event_id IS NOT NULL);
CREATE INDEX chat_messages_chat_created_idx ON public.chat_messages USING btree (chat_id, created_at);
CREATE UNIQUE INDEX chat_messages_client_uidx ON public.chat_messages USING btree (chat_id, client_id) WHERE (client_id IS NOT NULL);
CREATE INDEX chat_messages_created_idx ON public.chat_messages USING btree (created_at);
CREATE INDEX chat_messages_files_idx ON public.chat_messages USING btree (chat_id, seq) WHERE ((deleted_at IS NULL) AND (jsonb_array_length(attachments) > 0));
CREATE INDEX chat_messages_links_idx ON public.chat_messages USING btree (chat_id, seq) WHERE ((deleted_at IS NULL) AND (body_text ~ 'https?://'::text));
CREATE INDEX chat_messages_search_idx ON public.chat_messages USING gin (search);
-- RLS: включена
CREATE TRIGGER chat_messages_ack_bi BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_ack_bi();
CREATE TRIGGER chat_messages_bot_aiu AFTER INSERT OR UPDATE OF body_text, deleted_at ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_bot_aiu();
CREATE TRIGGER chat_messages_deleted_au AFTER UPDATE OF deleted_at ON chat_messages FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL) EXECUTE FUNCTION chat_messages_deleted_au();
CREATE TRIGGER chat_messages_files_aud AFTER DELETE OR UPDATE OF attachments ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_files_aud();
CREATE TRIGGER chat_messages_search_biu BEFORE INSERT OR UPDATE OF body_text, attachments ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_search_biu();
CREATE TRIGGER chat_messages_topic_guard_bi BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_topic_guard();
CREATE TRIGGER chat_messages_via_bi BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_messages_via_bi();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_pins
create table chat_pins (
  chat_id uuid not null,
  message_id uuid not null,
  pinned_by uuid,
  pinned_at timestamp with time zone default now() not null,
  constraint chat_pins_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_pins_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_pins_pinned_by_fkey FOREIGN KEY (pinned_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_pins_pkey PRIMARY KEY (chat_id, message_id)
);
CREATE INDEX chat_pins_message_idx ON public.chat_pins USING btree (message_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_poll_votes
create table chat_poll_votes (
  message_id uuid not null,
  option_id text not null,
  user_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint chat_poll_votes_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_polls(message_id) ON DELETE CASCADE,
  constraint chat_poll_votes_pkey PRIMARY KEY (message_id, option_id, user_id),
  constraint chat_poll_votes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX chat_poll_votes_user_idx ON public.chat_poll_votes USING btree (message_id, user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_polls
create table chat_polls (
  message_id uuid not null,
  question text not null,
  options jsonb not null,
  multiple boolean default false not null,
  anonymous boolean default false not null,
  created_by uuid,
  closed_at timestamp with time zone,
  closed_by uuid,
  constraint chat_polls_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_polls_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint chat_polls_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_polls_pkey PRIMARY KEY (message_id),
  constraint chat_polls_question_check CHECK (char_length(question) >= 1 AND char_length(question) <= 300)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_reactions
create table chat_reactions (
  message_id uuid not null,
  user_id uuid not null,
  emoji text not null,
  created_at timestamp with time zone default now() not null,
  constraint chat_reactions_emoji_check CHECK (char_length(emoji) >= 1 AND char_length(emoji) <= 16),
  constraint chat_reactions_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  constraint chat_reactions_pkey PRIMARY KEY (message_id, user_id, emoji),
  constraint chat_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица chat_scheduled
create table chat_scheduled (
  id uuid default gen_random_uuid() not null,
  chat_id uuid not null,
  author_id uuid not null,
  content jsonb,
  body_text text default ''::text not null,
  reply_to_seq bigint,
  attachments jsonb default '[]'::jsonb not null,
  send_at timestamp with time zone not null,
  status text default 'pending'::text not null,
  error text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  via_agent boolean default false not null,
  constraint chat_scheduled_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint chat_scheduled_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE CASCADE,
  constraint chat_scheduled_lengths_check CHECK (char_length(body_text) <= 10000 AND jsonb_typeof(attachments) = 'array'::text AND jsonb_array_length(attachments) <= 20),
  constraint chat_scheduled_pkey PRIMARY KEY (id),
  constraint chat_scheduled_status_check CHECK (status = ANY (ARRAY['pending'::text, 'failed'::text]))
);
CREATE INDEX chat_scheduled_attachments_idx ON public.chat_scheduled USING gin (attachments jsonb_path_ops);
CREATE INDEX chat_scheduled_author_idx ON public.chat_scheduled USING btree (author_id, chat_id);
CREATE INDEX chat_scheduled_due_idx ON public.chat_scheduled USING btree (send_at) WHERE (status = 'pending'::text);
-- RLS: включена
CREATE TRIGGER chat_scheduled_files_ad AFTER DELETE ON chat_scheduled FOR EACH ROW EXECUTE FUNCTION chat_scheduled_files_ad();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица class_sessions
create table class_sessions (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  class_type_id uuid,
  instructor_id uuid,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  capacity integer default 0 not null,
  booked_count integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint class_sessions_check CHECK (booked_count <= capacity),
  constraint class_sessions_check1 CHECK (ends_at > starts_at),
  constraint class_sessions_class_type_id_fkey FOREIGN KEY (class_type_id) REFERENCES class_types(id) ON DELETE SET NULL,
  constraint class_sessions_instructor_id_fkey FOREIGN KEY (instructor_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint class_sessions_pkey PRIMARY KEY (id),
  constraint class_sessions_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX class_sessions_studio_starts_idx ON public.class_sessions USING btree (studio_id, starts_at);
-- RLS: включена
create policy "class_sessions studio select" on class_sessions for select to authenticated
  using (studio_id = current_studio_id(auth.uid()));
create policy "class_sessions trainer write" on class_sessions for all to authenticated
  using (is_trainer(auth.uid(), studio_id))
  with check (is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица class_types
create table class_types (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  name text not null,
  description text,
  duration_minutes integer default 60 not null,
  created_at timestamp with time zone default now() not null,
  constraint class_types_pkey PRIMARY KEY (id),
  constraint class_types_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX class_types_studio_id_idx ON public.class_types USING btree (studio_id);
CREATE INDEX class_types_studio_id_idx1 ON public.class_types USING btree (studio_id);
CREATE INDEX class_types_studio_id_idx2 ON public.class_types USING btree (studio_id);
-- RLS: включена
create policy "class_types studio select" on class_types for select to authenticated
  using (studio_id = current_studio_id(auth.uid()));
create policy "class_types trainer write" on class_types for all to authenticated
  using (is_trainer(auth.uid(), studio_id))
  with check (is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица client_comments
create table client_comments (
  id uuid default gen_random_uuid() not null,
  client_id uuid not null,
  sale_id uuid,
  studio_id uuid not null,
  kind text default 'note'::text not null,
  body text not null,
  author_id uuid,
  author_name text,
  created_at timestamp with time zone default now() not null,
  edited_at timestamp with time zone,
  constraint client_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint client_comments_body_check CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 4000),
  constraint client_comments_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint client_comments_kind_check CHECK (kind = ANY (ARRAY['note'::text, 'sale'::text, 'imported'::text])),
  constraint client_comments_pkey PRIMARY KEY (id),
  constraint client_comments_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL,
  constraint client_comments_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX client_comments_client_idx ON public.client_comments USING btree (client_id, created_at DESC);
CREATE INDEX client_comments_sale_idx ON public.client_comments USING btree (sale_id) WHERE (sale_id IS NOT NULL);
CREATE INDEX client_comments_studio_idx ON public.client_comments USING btree (studio_id);
-- RLS: включена
create policy "client_comments author delete" on client_comments for delete to authenticated
  using ((author_id = (( SELECT auth.uid() AS uid)) OR author_id IS NULL) AND (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])));
create policy "client_comments author update" on client_comments for update to authenticated
  using (author_id = (( SELECT auth.uid() AS uid)) AND (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))
  with check (author_id = (( SELECT auth.uid() AS uid)));
create policy "client_comments ownerless update" on client_comments for update to authenticated
  using (author_id IS NULL AND (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))
  with check (author_id IS NULL);
create policy "client_comments staff insert" on client_comments for insert to authenticated
  with check ((studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])) AND author_id = (( SELECT auth.uid() AS uid)));
create policy "client_comments staff read" on client_comments for select to authenticated
  using (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]));
CREATE TRIGGER client_comments_biu BEFORE INSERT OR UPDATE ON client_comments FOR EACH ROW EXECUTE FUNCTION client_comments_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица client_memberships
create table client_memberships (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  client_id uuid not null,
  membership_id uuid not null,
  sale_id uuid,
  source text default 'admin'::text not null,
  started_at date default CURRENT_DATE,
  ends_at date,
  visits_left integer,
  status text default 'active'::text not null,
  created_at timestamp with time zone default now() not null,
  auto_renew_cancel_reason text,
  auto_renew boolean default false not null,
  auto_renew_cancelled_at timestamp with time zone,
  cancelled_at timestamp with time zone,
  cancel_reason text,
  cancel_source text,
  freeze_days_used integer default 0 not null,
  frozen_at date,
  frozen_until date,
  personal_left integer default 0 not null,
  balance_kind text default 'group'::text not null,
  starts_on_first_visit boolean default false not null,
  diagnostics_left integer default 0 not null,
  onec_ref text,
  constraint client_memberships_autorenew_reason_check CHECK (auto_renew_cancel_reason IS NULL OR (auto_renew_cancel_reason = ANY (ARRAY['self'::text, 'auto'::text]))),
  constraint client_memberships_balance_kind_check CHECK (balance_kind = ANY (ARRAY['group'::text, 'personal'::text])),
  constraint client_memberships_cancel_source_check CHECK (cancel_source = ANY (ARRAY['admin'::text, 'mobile'::text, 'system'::text])),
  constraint client_memberships_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint client_memberships_freeze_days_used_check CHECK (freeze_days_used >= 0),
  constraint client_memberships_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES memberships(id) ON DELETE RESTRICT,
  constraint client_memberships_pkey PRIMARY KEY (id),
  constraint client_memberships_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL,
  constraint client_memberships_source_check CHECK (source = ANY (ARRAY['admin'::text, 'mobile'::text])),
  constraint client_memberships_status_check CHECK (status = ANY (ARRAY['active'::text, 'frozen'::text, 'pending'::text, 'replaced'::text, 'expired'::text, 'cancelled'::text, 'refunded'::text])) NOT VALID,
  constraint client_memberships_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX client_memberships_client_idx ON public.client_memberships USING btree (client_id);
CREATE INDEX client_memberships_client_status_idx ON public.client_memberships USING btree (client_id, status, ends_at);
CREATE UNIQUE INDEX client_memberships_one_live_per_balance ON public.client_memberships USING btree (client_id, balance_kind) WHERE (status = ANY (ARRAY['active'::text, 'frozen'::text]));
CREATE UNIQUE INDEX client_memberships_onec_ref_key ON public.client_memberships USING btree (onec_ref) WHERE (onec_ref IS NOT NULL);
CREATE INDEX client_memberships_sale_idx ON public.client_memberships USING btree (sale_id);
CREATE INDEX client_memberships_studio_idx ON public.client_memberships USING btree (studio_id);
-- RLS: включена
create policy "client_memberships network update" on client_memberships for update to authenticated
  using (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]));
create policy "client_memberships self or trainer select" on client_memberships for select to authenticated
  using ((studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])) OR (client_id IN ( SELECT c.id
   FROM clients c
  WHERE c.user_id = (( SELECT auth.uid() AS uid)))));
create policy "client_memberships trainer write" on client_memberships for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER client_memberships_after_delete AFTER DELETE ON client_memberships FOR EACH ROW EXECUTE FUNCTION client_memberships_after_delete();
CREATE TRIGGER client_memberships_awaiting_no_end_biu BEFORE INSERT OR UPDATE OF ends_at, started_at, starts_on_first_visit ON client_memberships FOR EACH ROW EXECUTE FUNCTION client_memberships_awaiting_no_end();
CREATE TRIGGER client_memberships_packages_fill_bi BEFORE INSERT ON client_memberships FOR EACH ROW EXECUTE FUNCTION client_memberships_packages_fill();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью client_packages_list
-- настройки: security_invoker=true
create view client_packages_list as
 SELECT s.id,
    s.studio_id,
    s.client_id,
    s.membership_id,
    s.admin_name,
    s.trainer_id,
    s.trainer_name,
    s.sold_at,
    s.total_amount,
    s.sale_kind,
    s.comment,
    s.membership_note,
    s.created_at,
    (((((((((((((((COALESCE(cl.last_name, ''::text) || ' '::text) || COALESCE(cl.first_name, ''::text)) || ' '::text) || COALESCE(cl.full_name, ''::text)) || ' '::text) || COALESCE(cl.phone, ''::text)) || ' '::text) || COALESCE(cl.phone2, ''::text)) || ' '::text) || COALESCE(cl.email, ''::text)) || ' '::text) || COALESCE(m.name, ''::text)) || ' '::text) || COALESCE(s.trainer_name, ''::text)) || ' '::text) || COALESCE(s.admin_name, ''::text) AS search_text,
        CASE
            WHEN cl.id IS NULL THEN NULL::json
            ELSE json_build_object('id', cl.id, 'full_name', cl.full_name, 'first_name', cl.first_name, 'last_name', cl.last_name, 'phone', cl.phone, 'email', cl.email)
        END AS clients,
        CASE
            WHEN m.id IS NULL THEN NULL::json
            ELSE json_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'visits_count', m.visits_count, 'personal_count', m.personal_count, 'diagnostics_count', m.diagnostics_count)
        END AS memberships,
    ( SELECT c.status
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS membership_status,
    ( SELECT c.visits_left
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS visits_left,
    ( SELECT c.personal_left
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS personal_left,
    ( SELECT c.ends_at
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS ends_at,
    ( SELECT
                CASE
                    WHEN count(i.id) = 0 THEN json_build_array(json_build_object('id', NULL::unknown, 'amount', s.total_amount, 'due_date', s.sold_at, 'paid', true, 'paid_at', s.sold_at, 'payment_method', s.payment_method, 'refunded', false))
                    ELSE json_agg(json_build_object('id', i.id, 'amount', i.amount, 'due_date', i.due_date, 'paid', i.paid, 'paid_at', i.paid_at, 'payment_method', i.payment_method, 'refunded', i.refunded) ORDER BY i.due_date, i.created_at)
                END AS json_agg
           FROM sale_installments i
          WHERE i.sale_id = s.id) AS payments,
    ( SELECT
                CASE
                    WHEN count(i.id) = 0 THEN s.total_amount
                    ELSE COALESCE(sum(i.amount) FILTER (WHERE i.paid), 0::numeric)
                END AS "coalesce"
           FROM sale_installments i
          WHERE i.sale_id = s.id) AS paid_amount,
    ( SELECT min(i.due_date) AS min
           FROM sale_installments i
          WHERE i.sale_id = s.id AND NOT i.paid AND NOT i.refunded) AS next_due_date,
    ( SELECT
                CASE
                    WHEN p.refunded_count > 0 OR (( SELECT c.status
                       FROM client_memberships c
                      WHERE c.sale_id = s.id
                      ORDER BY c.created_at DESC
                     LIMIT 1)) = 'refunded'::text THEN 'refunded'::text
                    WHEN p.unpaid_count = 0 THEN 'paid'::text
                    WHEN p.next_due < (now() AT TIME ZONE st.timezone)::date THEN 'overdue'::text
                    WHEN p.next_due <= ((now() AT TIME ZONE st.timezone)::date + 2) THEN 'soon'::text
                    ELSE 'pending'::text
                END AS "case"
           FROM ( SELECT min(i.due_date) FILTER (WHERE NOT i.paid AND NOT i.refunded) AS next_due,
                    count(i.id) FILTER (WHERE NOT i.paid AND NOT i.refunded) AS unpaid_count,
                    count(i.id) FILTER (WHERE i.refunded) AS refunded_count
                   FROM sale_installments i
                  WHERE i.sale_id = s.id) p) AS payment_state,
    ( SELECT c.started_at
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS membership_started_at,
    COALESCE(( SELECT c.starts_on_first_visit
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1), false) AS starts_on_first_visit,
    s.source,
    s.promo_code,
    ( SELECT c.diagnostics_left
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS diagnostics_left,
        CASE
            WHEN s.onec_ref IS NOT NULL THEN 'import'::text
            WHEN s.source = 'mobile'::text THEN 'mobile'::text
            ELSE 'admin'::text
        END AS added_via,
    s.seller_id,
    ( SELECT
                CASE
                    WHEN m.kind = 'personal'::text THEN c.personal_left
                    ELSE c.visits_left
                END AS visits_left
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS balance_left,
    ( SELECT
                CASE
                    WHEN c.status = 'active'::text AND COALESCE(c.starts_on_first_visit, false) AND c.started_at IS NULL THEN 'awaiting'::text
                    WHEN c.status = 'active'::text AND c.ends_at < (now() AT TIME ZONE st.timezone)::date THEN 'expired'::text
                    ELSE c.status
                END AS status
           FROM client_memberships c
          WHERE c.sale_id = s.id
          ORDER BY c.created_at DESC
         LIMIT 1) AS membership_state,
    st.name AS studio_name,
    s.transferred_from_name,
    s.transferred_at
   FROM sales s
     JOIN studios st ON st.id = s.studio_id AND st.format = 'packages'::text
     LEFT JOIN clients cl ON cl.id = s.client_id
     LEFT JOIN memberships m ON m.id = s.membership_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица client_requests
create table client_requests (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  client_id uuid not null,
  user_id uuid,
  kind text not null,
  goals text[] default '{}'::text[] not null,
  goal_other text,
  comment text,
  created_at timestamp with time zone default now() not null,
  processed_at timestamp with time zone,
  processed_by uuid,
  processed_by_name text,
  constraint client_requests_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint client_requests_kind_check CHECK (kind = ANY (ARRAY['personal'::text, 'diagnostic'::text])),
  constraint client_requests_pkey PRIMARY KEY (id),
  constraint client_requests_processed_by_fkey FOREIGN KEY (processed_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint client_requests_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint client_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX client_requests_client_idx ON public.client_requests USING btree (client_id);
CREATE INDEX client_requests_studio_created_idx ON public.client_requests USING btree (studio_id, created_at DESC);
CREATE INDEX client_requests_studio_open_idx ON public.client_requests USING btree (studio_id, created_at DESC) WHERE (processed_at IS NULL);
-- RLS: включена
create policy "client_requests own select" on client_requests for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)));
create policy "client_requests staff" on client_requests for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER client_requests_club_shell_ad AFTER DELETE ON client_requests REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_requests_club_shell_ai AFTER INSERT ON client_requests REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_requests_club_shell_au AFTER UPDATE ON client_requests REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_requests_guard_bu BEFORE UPDATE ON client_requests FOR EACH ROW EXECUTE FUNCTION client_requests_guard();
-- права anon: нет
-- права authenticated: delete, select, update

-- ======================================================================
-- Вью client_requests_list
-- настройки: security_invoker=true
create view client_requests_list as
 SELECT r.id,
    r.studio_id,
    r.client_id,
    r.kind,
    r.goals,
    r.goal_other,
    r.comment,
    r.created_at,
    r.processed_at,
    r.processed_by_name,
        CASE
            WHEN c.id IS NULL THEN NULL::json
            ELSE json_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'full_name', c.full_name, 'phone', c.phone, 'email', c.email, 'crm_link', c.crm_link)
        END AS client,
    c.last_name AS client_last_name,
    c.first_name AS client_first_name,
    c.full_name AS client_full_name,
    r.processed_at IS NOT NULL AS is_done,
    st.name AS studio_name
   FROM client_requests r
     LEFT JOIN clients c ON c.id = r.client_id
     LEFT JOIN studios st ON st.id = r.studio_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Вью client_stats_30d_mv
create view client_stats_30d_mv as
 WITH base AS (
         SELECT bl.studio_id,
            bl.user_id,
            count(*)::integer AS visits_30d,
            COALESCE(sum(bl.calories), 0::bigint)::integer AS calories_30d
           FROM bookings_log bl
          WHERE bl.status = 'attended'::text AND bl.starts_at >= (now() - '30 days'::interval)
          GROUP BY bl.studio_id, bl.user_id
        )
 SELECT studio_id,
    user_id,
    visits_30d,
    calories_30d,
    cume_dist() OVER (PARTITION BY studio_id ORDER BY visits_30d) AS visits_percentile,
    cume_dist() OVER (PARTITION BY studio_id ORDER BY calories_30d) AS calories_percentile,
    count(*) OVER (PARTITION BY studio_id) AS cohort_size
   FROM base;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица client_trainer_comments
create table client_trainer_comments (
  id uuid default gen_random_uuid() not null,
  trainer_id uuid not null,
  studio_id uuid,
  user_id uuid,
  is_anonymous boolean default false not null,
  author_name text,
  author_public text,
  message text not null,
  status text default 'pending'::text not null,
  moderated_by uuid,
  moderated_by_name text,
  moderated_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint client_trainer_comments_anonymous_check CHECK (NOT is_anonymous OR author_name IS NULL AND author_public IS NULL),
  constraint client_trainer_comments_lengths_check CHECK (char_length(btrim(message)) >= 1 AND char_length(btrim(message)) <= 2000 AND COALESCE(char_length(author_name), 0) <= 200 AND COALESCE(char_length(author_public), 0) <= 200 AND COALESCE(char_length(moderated_by_name), 0) <= 200),
  constraint client_trainer_comments_moderated_by_fkey FOREIGN KEY (moderated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint client_trainer_comments_pkey PRIMARY KEY (id),
  constraint client_trainer_comments_status_check CHECK (status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])),
  constraint client_trainer_comments_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint client_trainer_comments_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE,
  constraint client_trainer_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX client_trainer_comments_status_idx ON public.client_trainer_comments USING btree (status, created_at DESC);
CREATE INDEX client_trainer_comments_studio_idx ON public.client_trainer_comments USING btree (studio_id);
CREATE INDEX client_trainer_comments_trainer_idx ON public.client_trainer_comments USING btree (trainer_id, status, created_at DESC);
CREATE INDEX client_trainer_comments_user_idx ON public.client_trainer_comments USING btree (user_id);
-- RLS: включена
create policy "client_trainer_comments client insert" on client_trainer_comments for insert to authenticated
  with check (user_id = auth.uid() AND status = 'pending'::text AND client_can_rate_trainer(trainer_id));
create policy "client_trainer_comments own or staff select" on client_trainer_comments for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT is_staff(auth.uid()) AS is_staff));
create policy "client_trainer_comments staff delete" on client_trainer_comments for delete to authenticated
  using (( SELECT is_staff(auth.uid()) AS is_staff));
create policy "client_trainer_comments staff update" on client_trainer_comments for update to authenticated
  using (( SELECT is_staff(auth.uid()) AS is_staff))
  with check (( SELECT is_staff(auth.uid()) AS is_staff));
CREATE TRIGGER client_trainer_comments_club_shell_ad AFTER DELETE ON client_trainer_comments REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_trainer_comments_club_shell_ai AFTER INSERT ON client_trainer_comments REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_trainer_comments_club_shell_au AFTER UPDATE ON client_trainer_comments REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER client_trainer_comments_insert_guard_bi BEFORE INSERT ON client_trainer_comments FOR EACH ROW EXECUTE FUNCTION client_trainer_comments_insert_guard();
CREATE TRIGGER client_trainer_comments_update_guard_bu BEFORE UPDATE ON client_trainer_comments FOR EACH ROW EXECUTE FUNCTION client_trainer_comments_update_guard();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица client_weights
create table client_weights (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  weight_kg numeric(5,1) not null,
  measured_at timestamp with time zone default now() not null,
  source text default 'manual'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint client_weights_pkey PRIMARY KEY (id),
  constraint client_weights_source_check CHECK (source = ANY (ARRAY['onboarding'::text, 'manual'::text])),
  constraint client_weights_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint client_weights_weight_range CHECK (weight_kg >= 20::numeric AND weight_kg <= 300::numeric)
);
CREATE UNIQUE INDEX client_weights_onboarding_once ON public.client_weights USING btree (user_id) WHERE (source = 'onboarding'::text);
CREATE INDEX client_weights_user_measured_idx ON public.client_weights USING btree (user_id, measured_at DESC);
-- RLS: включена
create policy "client_weights network staff read" on client_weights for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.user_id = client_weights.user_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
create policy "client_weights own" on client_weights for all to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)))
  with check (user_id = (( SELECT auth.uid() AS uid)));
create policy "client_weights staff read" on client_weights for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.user_id = client_weights.user_id AND (c.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица clients
create table clients (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  user_id uuid,
  full_name text not null,
  first_name text,
  last_name text,
  phone text,
  email text,
  birthday date,
  gender text,
  notes text,
  registration_date date,
  last_visit_date date,
  crm_link text,
  photo_url text,
  created_at timestamp with time zone default now() not null,
  phone2 text,
  onec_ref text,
  source text default 'admin'::text not null,
  app_last_seen_at timestamp with time zone,
  constraint clients_pkey PRIMARY KEY (id),
  constraint clients_source_check CHECK (source = ANY (ARRAY['admin'::text, 'import'::text, 'mobile'::text])),
  constraint clients_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint clients_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX clients_email_norm_idx ON public.clients USING btree (lower(btrim(email))) WHERE (email IS NOT NULL);
CREATE INDEX clients_email_trgm_idx ON public.clients USING gin (email gin_trgm_ops);
CREATE INDEX clients_email_unlinked_idx ON public.clients USING btree (lower(TRIM(BOTH FROM email))) WHERE ((user_id IS NULL) AND (email IS NOT NULL));
CREATE UNIQUE INDEX clients_onec_ref_key ON public.clients USING btree (onec_ref) WHERE (onec_ref IS NOT NULL);
CREATE INDEX clients_phone2_key_idx ON public.clients USING btree (client_phone_key(phone2)) WHERE (phone2 IS NOT NULL);
CREATE INDEX clients_phone_key_idx ON public.clients USING btree (client_phone_key(phone)) WHERE (phone IS NOT NULL);
CREATE INDEX clients_phone_trgm_idx ON public.clients USING gin (phone gin_trgm_ops);
CREATE INDEX clients_photo_file_idx ON public.clients USING btree ("substring"(photo_url, '/avatars/(.*)$'::text)) WHERE (photo_url IS NOT NULL);
CREATE INDEX clients_search_name_trgm_idx ON public.clients USING gin ((((((COALESCE(last_name, ''::text) || ' '::text) || COALESCE(first_name, ''::text)) || ' '::text) || COALESCE(full_name, ''::text))) gin_trgm_ops);
CREATE INDEX clients_studio_created_idx ON public.clients USING btree (studio_id, created_at DESC);
CREATE INDEX clients_studio_idx ON public.clients USING btree (studio_id);
CREATE INDEX clients_user_idx ON public.clients USING btree (user_id);
-- RLS: включена
create policy "clients self or trainer select" on clients for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])));
create policy "clients self update" on clients for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy "clients trainer write" on clients for all to authenticated
  using (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]));
CREATE TRIGGER clients_app_activity_cleanup_ad AFTER DELETE ON clients FOR EACH ROW EXECUTE FUNCTION clients_app_activity_cleanup();
CREATE TRIGGER clients_comments_studio_au AFTER UPDATE OF studio_id ON clients FOR EACH ROW WHEN (old.studio_id IS DISTINCT FROM new.studio_id) EXECUTE FUNCTION client_comments_follow_client();
CREATE TRIGGER clients_contact_account_sync_au AFTER UPDATE OF email, phone, phone2 ON clients FOR EACH ROW EXECUTE FUNCTION clients_contact_account_sync();
CREATE TRIGGER clients_contacts_unique_guard_biu BEFORE INSERT OR UPDATE OF email, phone, phone2, studio_id ON clients FOR EACH ROW EXECUTE FUNCTION clients_contacts_unique_guard();
CREATE TRIGGER clients_files_purge_aud AFTER DELETE OR UPDATE OF photo_url ON clients FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('avatars', 'photo_url');
CREATE TRIGGER clients_guard_self_update BEFORE UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION clients_guard_self_update();
CREATE TRIGGER clients_link_bookings_au AFTER UPDATE OF user_id ON clients FOR EACH ROW EXECUTE FUNCTION clients_link_bookings();
CREATE TRIGGER clients_network_unique_guard_biu BEFORE INSERT OR UPDATE OF email, studio_id, user_id ON clients FOR EACH ROW EXECUTE FUNCTION clients_network_unique_guard();
CREATE TRIGGER clients_notes_to_comments_aiu AFTER INSERT OR UPDATE OF notes ON clients FOR EACH ROW EXECUTE FUNCTION clients_notes_to_comments();
CREATE TRIGGER clients_nps_anonymize_bd BEFORE DELETE ON clients FOR EACH ROW EXECUTE FUNCTION nps_responses_anonymize_client();
CREATE TRIGGER clients_push_cleanup_ad AFTER DELETE ON clients FOR EACH ROW EXECUTE FUNCTION clients_push_cleanup();
CREATE TRIGGER clients_source_guard_biu BEFORE INSERT OR UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION clients_source_guard();
CREATE TRIGGER clients_sync_full_name BEFORE INSERT OR UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION clients_sync_full_name();
CREATE TRIGGER clients_sync_profile_studio AFTER INSERT OR UPDATE OF studio_id, user_id ON clients FOR EACH ROW EXECUTE FUNCTION sync_profile_studio();
CREATE TRIGGER clients_wipe_account_ad AFTER DELETE ON clients FOR EACH ROW EXECUTE FUNCTION clients_wipe_account();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью clients_with_status
-- настройки: security_invoker=true
create view clients_with_status as
 SELECT c.id,
    c.studio_id,
    c.user_id,
    c.full_name,
    c.first_name,
    c.last_name,
    c.phone,
    c.email,
    c.birthday,
    c.gender,
    c.notes,
    c.registration_date,
    c.last_visit_date,
    c.crm_link,
    c.photo_url,
    c.created_at,
    c.phone2,
    c.onec_ref,
    c.source,
    c.app_last_seen_at,
    (((COALESCE(c.last_name, ''::text) || ' '::text) || COALESCE(c.first_name, ''::text)) || ' '::text) || COALESCE(c.full_name, ''::text) AS search_name,
        CASE
            WHEN st.has_active THEN 'chk'::text
            WHEN st.has_any THEN 'bchk'::text
            ELSE 'pchk'::text
        END AS club_status,
    mp.primary_goal::text AS primary_goal
   FROM clients c
     LEFT JOIN member_profiles mp ON mp.user_id = c.user_id
     LEFT JOIN LATERAL ( SELECT count(*) > 0 AS has_any,
            COALESCE(bool_or(cm.status = 'frozen'::text OR cm.status = 'active'::text AND (cm.ends_at IS NULL OR cm.ends_at >= CURRENT_DATE)), false) AS has_active
           FROM client_memberships cm
             LEFT JOIN memberships m ON m.id = cm.membership_id
          WHERE cm.client_id = c.id AND m.kind IS DISTINCT FROM 'trial'::text) st ON true;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица club_settings
create table club_settings (
  id boolean default true not null,
  write_url text,
  call_url text,
  feedback_url text,
  cancel_booking_minutes integer default 180 not null,
  updated_at timestamp with time zone default now() not null,
  app_name text,
  app_icon_path text,
  constraint club_settings_app_name_len CHECK (app_name IS NULL OR char_length(app_name) >= 1 AND char_length(app_name) <= 30),
  constraint club_settings_pkey PRIMARY KEY (id),
  constraint club_settings_single_row CHECK (id)
);
-- RLS: включена
create policy "club_settings read" on club_settings for select to anon, authenticated
  using (true);
create policy "club_settings write" on club_settings for all to authenticated
  using (has_admin_section(auth.uid(), 'app'::text))
  with check (has_admin_section(auth.uid(), 'app'::text));
CREATE TRIGGER club_settings_icons_purge_aud AFTER DELETE OR UPDATE OF app_icon_path ON club_settings FOR EACH ROW EXECUTE FUNCTION app_icons_purge_aud();
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица dev_test_checks
create table dev_test_checks (
  item_id uuid not null,
  user_id uuid not null,
  checked_at timestamp with time zone default now() not null,
  constraint dev_test_checks_item_id_fkey FOREIGN KEY (item_id) REFERENCES dev_test_items(id) ON DELETE CASCADE,
  constraint dev_test_checks_pkey PRIMARY KEY (item_id, user_id),
  constraint dev_test_checks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX dev_test_checks_user_idx ON public.dev_test_checks USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица dev_test_comments
create table dev_test_comments (
  id uuid default gen_random_uuid() not null,
  plan_id uuid not null,
  author_id uuid,
  body text not null,
  client_id uuid,
  created_at timestamp with time zone default now() not null,
  edited_at timestamp with time zone,
  constraint dev_test_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint dev_test_comments_body_check CHECK (char_length(body) >= 1 AND char_length(body) <= 5000),
  constraint dev_test_comments_pkey PRIMARY KEY (id),
  constraint dev_test_comments_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES dev_test_plans(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX dev_test_comments_client_idx ON public.dev_test_comments USING btree (author_id, client_id) WHERE (client_id IS NOT NULL);
CREATE INDEX dev_test_comments_plan_idx ON public.dev_test_comments USING btree (plan_id, created_at DESC, id DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица dev_test_finishes
create table dev_test_finishes (
  plan_id uuid not null,
  user_id uuid not null,
  finished_at timestamp with time zone default now() not null,
  constraint dev_test_finishes_pkey PRIMARY KEY (plan_id, user_id),
  constraint dev_test_finishes_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES dev_test_plans(id) ON DELETE CASCADE,
  constraint dev_test_finishes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица dev_test_items
create table dev_test_items (
  id uuid default gen_random_uuid() not null,
  plan_id uuid not null,
  key text not null,
  title text not null,
  details text,
  sort_order integer default 0 not null,
  constraint dev_test_items_pkey PRIMARY KEY (id),
  constraint dev_test_items_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES dev_test_plans(id) ON DELETE CASCADE,
  constraint dev_test_items_plan_id_key_key UNIQUE (plan_id, key)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица dev_test_plans
create table dev_test_plans (
  id uuid default gen_random_uuid() not null,
  key text not null,
  title text not null,
  description text,
  sort_order integer default 0 not null,
  archived boolean default false not null,
  created_at timestamp with time zone default now() not null,
  constraint dev_test_plans_key_key UNIQUE (key),
  constraint dev_test_plans_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица employees
create table employees (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  user_id uuid,
  full_name text not null,
  email text,
  role_title text,
  hourly_rate_cents integer,
  active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  constraint employees_pkey PRIMARY KEY (id),
  constraint employees_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint employees_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX employees_studio_id_idx ON public.employees USING btree (studio_id);
CREATE INDEX employees_studio_id_idx1 ON public.employees USING btree (studio_id);
CREATE INDEX employees_studio_id_idx2 ON public.employees USING btree (studio_id);
-- RLS: включена
create policy "employees admin write" on employees for all to authenticated
  using (has_role(auth.uid(), studio_id, 'admin'::app_role) OR has_role(auth.uid(), studio_id, 'owner'::app_role))
  with check (has_role(auth.uid(), studio_id, 'admin'::app_role) OR has_role(auth.uid(), studio_id, 'owner'::app_role));
create policy "employees trainer select" on employees for select to authenticated
  using (is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица feedback
create table feedback (
  id uuid default gen_random_uuid() not null,
  topic text not null,
  message text not null,
  mood text,
  client_name text,
  client_contact text,
  status text default 'pending'::text not null,
  resolved_by uuid,
  resolved_by_name text,
  resolved_at timestamp with time zone,
  resolution_comment text,
  created_at timestamp with time zone default now() not null,
  studio_id uuid,
  source text,
  constraint feedback_lengths_check CHECK (char_length(btrim(message)) >= 1 AND char_length(btrim(message)) <= 4000 AND COALESCE(char_length(client_name), 0) <= 200 AND COALESCE(char_length(client_contact), 0) <= 200 AND COALESCE(char_length(resolution_comment), 0) <= 4000) NOT VALID,
  constraint feedback_mood_check CHECK ((mood = ANY (ARRAY['negative'::text, 'neutral'::text, 'positive'::text])) OR mood IS NULL),
  constraint feedback_pkey PRIMARY KEY (id),
  constraint feedback_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint feedback_source_check CHECK (source IS NULL OR (source = ANY (ARRAY['app'::text, 'link'::text, 'portal'::text]))),
  constraint feedback_status_check CHECK (status = ANY (ARRAY['pending'::text, 'resolved'::text])),
  constraint feedback_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint feedback_topic_check CHECK (topic = ANY (ARRAY['training'::text, 'staff'::text, 'cleanliness'::text, 'app'::text, 'idea'::text, 'thanks'::text, 'other'::text]))
);
CREATE INDEX feedback_status_idx ON public.feedback USING btree (status, created_at DESC);
CREATE INDEX feedback_studio_status_idx ON public.feedback USING btree (studio_id, status, created_at DESC);
-- RLS: включена
create policy "feedback public insert" on feedback for insert to anon, authenticated
  with check (studio_id IS NOT NULL AND status = 'pending'::text AND (source = ANY (ARRAY['app'::text, 'link'::text])));
create policy "feedback staff delete" on feedback for delete to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "feedback staff insert" on feedback for insert to authenticated
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "feedback staff select" on feedback for select to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "feedback staff update" on feedback for update to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text])
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
CREATE TRIGGER feedback_club_shell_ad AFTER DELETE ON feedback REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER feedback_club_shell_ai AFTER INSERT ON feedback REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER feedback_club_shell_au AFTER UPDATE ON feedback REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER feedback_insert_guard_bi BEFORE INSERT ON feedback FOR EACH ROW EXECUTE FUNCTION feedback_insert_guard();
-- права anon: insert
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью feedback_list
-- настройки: security_invoker=true
create view feedback_list as
 SELECT f.id,
    f.topic,
    f.message,
    f.mood,
    f.client_name,
    f.client_contact,
    f.status,
    f.resolved_by,
    f.resolved_by_name,
    f.resolved_at,
    f.resolution_comment,
    f.created_at,
    f.studio_id,
    f.source,
        CASE f.mood
            WHEN 'negative'::text THEN 0
            WHEN 'neutral'::text THEN 1
            WHEN 'positive'::text THEN 2
            ELSE NULL::integer
        END AS mood_rank,
        CASE f.topic
            WHEN 'other'::text THEN 1
            WHEN 'idea'::text THEN 2
            WHEN 'app'::text THEN 3
            WHEN 'staff'::text THEN 4
            WHEN 'thanks'::text THEN 5
            WHEN 'training'::text THEN 6
            WHEN 'cleanliness'::text THEN 7
            ELSE 8
        END AS topic_rank,
    st.name AS studio_name
   FROM feedback f
     LEFT JOIN studios st ON st.id = f.studio_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_bases
create table kb_bases (
  id uuid default gen_random_uuid() not null,
  title text not null,
  rail_title text not null,
  icon text default 'notebook'::text not null,
  description text default ''::text not null,
  sort_order integer default 0 not null,
  show_in_rail boolean default true not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  protect_content boolean default false not null,
  brand_color text,
  constraint kb_bases_brand_color_check CHECK (brand_color ~ '^#[0-9a-f]{6}$'::text),
  constraint kb_bases_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_bases_description_check CHECK (char_length(description) <= 500),
  constraint kb_bases_pkey PRIMARY KEY (id),
  constraint kb_bases_rail_title_check CHECK (char_length(btrim(rail_title)) >= 1 AND char_length(btrim(rail_title)) <= 16),
  constraint kb_bases_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 80)
);
-- RLS: включена
create policy "kb_bases admin write" on kb_bases for all to authenticated
  using (( SELECT kb_is_admin(auth.uid()) AS kb_is_admin))
  with check (( SELECT kb_is_admin(auth.uid()) AS kb_is_admin));
create policy "kb_bases read" on kb_bases for select to authenticated
  using (id = ANY ((( SELECT auth_kb_view_base_ids() AS auth_kb_view_base_ids))::uuid[]));
CREATE TRIGGER kb_bases_access_mark_aid AFTER INSERT OR DELETE ON kb_bases FOR EACH ROW EXECUTE FUNCTION kb_bases_access_mark();
CREATE TRIGGER kb_bases_bd BEFORE DELETE ON kb_bases FOR EACH ROW EXECUTE FUNCTION kb_bases_bd();
CREATE TRIGGER kb_bases_bi BEFORE INSERT ON kb_bases FOR EACH ROW EXECUTE FUNCTION kb_bases_bi();
CREATE TRIGGER kb_bases_bu BEFORE UPDATE ON kb_bases FOR EACH ROW EXECUTE FUNCTION kb_bases_bu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_checks
create table kb_checks (
  user_id uuid default auth.uid() not null,
  node_id uuid not null,
  base_id uuid not null,
  block_id text not null,
  checked_at timestamp with time zone default now() not null,
  constraint kb_checks_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_checks_block_id_check CHECK (char_length(block_id) >= 1 AND char_length(block_id) <= 64),
  constraint kb_checks_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_checks_pkey PRIMARY KEY (user_id, node_id, block_id),
  constraint kb_checks_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "kb_checks own" on kb_checks for all to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)))
  with check (user_id = (( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM kb_nodes n
  WHERE n.id = kb_checks.node_id AND n.base_id = kb_checks.base_id AND n.kind = 'article'::text)));
-- права anon: нет
-- права authenticated: delete, insert, select

-- ======================================================================
-- Таблица kb_drafts
create table kb_drafts (
  node_id uuid not null,
  base_id uuid not null,
  content jsonb not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  constraint kb_drafts_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_drafts_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_drafts_pkey PRIMARY KEY (node_id),
  constraint kb_drafts_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX kb_drafts_base_idx ON public.kb_drafts USING btree (base_id);
-- RLS: включена
create policy "kb_drafts editor" on kb_drafts for all to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]))
  with check ((EXISTS ( SELECT 1
   FROM kb_nodes n
  WHERE n.id = kb_drafts.node_id AND (n.base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])))));
CREATE TRIGGER kb_drafts_biu BEFORE INSERT OR UPDATE ON kb_drafts FOR EACH ROW EXECUTE FUNCTION kb_drafts_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_favorites
create table kb_favorites (
  user_id uuid default auth.uid() not null,
  node_id uuid not null,
  base_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint kb_favorites_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_favorites_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_favorites_pkey PRIMARY KEY (user_id, node_id),
  constraint kb_favorites_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX kb_favorites_base_idx ON public.kb_favorites USING btree (user_id, base_id);
-- RLS: включена
create policy "kb_favorites own" on kb_favorites for all to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)))
  with check (user_id = (( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM kb_nodes n
  WHERE n.id = kb_favorites.node_id AND n.base_id = kb_favorites.base_id)));
-- права anon: нет
-- права authenticated: delete, insert, select

-- ======================================================================
-- Таблица kb_file_purge
create table kb_file_purge (
  id bigint default nextval('kb_file_purge_id_seq'::regclass) not null,
  base_id uuid,
  node_id uuid,
  queued_at timestamp with time zone default now() not null,
  folder text,
  constraint kb_file_purge_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица kb_grants
create table kb_grants (
  id uuid default gen_random_uuid() not null,
  base_id uuid not null,
  node_id uuid,
  subject_type text default 'user'::text not null,
  subject_id uuid not null,
  level text not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint kb_grants_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_grants_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_grants_level_check CHECK (level = ANY (ARRAY['view'::text, 'edit'::text])),
  constraint kb_grants_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_grants_pkey PRIMARY KEY (id),
  constraint kb_grants_subject_type_check CHECK (subject_type = 'user'::text)
);
CREATE UNIQUE INDEX kb_grants_base_subject_uidx ON public.kb_grants USING btree (base_id, subject_type, subject_id) WHERE (node_id IS NULL);
CREATE UNIQUE INDEX kb_grants_node_subject_uidx ON public.kb_grants USING btree (node_id, subject_type, subject_id) WHERE (node_id IS NOT NULL);
CREATE INDEX kb_grants_subject_idx ON public.kb_grants USING btree (subject_type, subject_id);
-- RLS: включена
create policy "kb_grants admin write" on kb_grants for all to authenticated
  using (node_id IS NOT NULL AND ( SELECT kb_is_admin(auth.uid()) AS kb_is_admin))
  with check (node_id IS NOT NULL AND ( SELECT kb_is_admin(auth.uid()) AS kb_is_admin));
create policy "kb_grants read" on kb_grants for select to authenticated
  using (subject_type = 'user'::text AND subject_id = (( SELECT auth.uid() AS uid)) OR ( SELECT kb_is_admin(auth.uid()) AS kb_is_admin));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_node_access
create table kb_node_access (
  id uuid default gen_random_uuid() not null,
  node_id uuid not null,
  base_id uuid not null,
  subject_type text not null,
  subject_id uuid not null,
  unit_members text default 'all'::text not null,
  with_subunits boolean default true not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint kb_node_access_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_node_access_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_node_access_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_node_access_pkey PRIMARY KEY (id),
  constraint kb_node_access_subject_type_check CHECK (subject_type = ANY (ARRAY['user'::text, 'position'::text, 'unit'::text, 'role'::text])),
  constraint kb_node_access_unit_members_check CHECK (unit_members = ANY (ARRAY['all'::text, 'heads'::text]))
);
CREATE INDEX kb_node_access_base_idx ON public.kb_node_access USING btree (base_id);
CREATE INDEX kb_node_access_subject_idx ON public.kb_node_access USING btree (subject_type, subject_id);
CREATE UNIQUE INDEX kb_node_access_subject_uidx ON public.kb_node_access USING btree (node_id, subject_type, subject_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица kb_node_tags
create table kb_node_tags (
  node_id uuid not null,
  tag_id uuid not null,
  base_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint kb_node_tags_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_node_tags_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_node_tags_pkey PRIMARY KEY (node_id, tag_id),
  constraint kb_node_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES kb_tags(id) ON DELETE CASCADE
);
CREATE INDEX kb_node_tags_base_idx ON public.kb_node_tags USING btree (base_id);
CREATE INDEX kb_node_tags_tag_idx ON public.kb_node_tags USING btree (tag_id);
-- RLS: включена
create policy "kb_node_tags editor write" on kb_node_tags for all to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]))
  with check ((EXISTS ( SELECT 1
   FROM kb_nodes n
  WHERE n.id = kb_node_tags.node_id AND (n.base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])))));
create policy "kb_node_tags read" on kb_node_tags for select to authenticated
  using ((base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])) OR (base_id = ANY ((( SELECT auth_kb_view_base_ids() AS auth_kb_view_base_ids))::uuid[])) AND (EXISTS ( SELECT 1
   FROM kb_nodes n
  WHERE n.id = kb_node_tags.node_id)));
CREATE TRIGGER kb_node_tags_bi BEFORE INSERT ON kb_node_tags FOR EACH ROW EXECUTE FUNCTION kb_node_tags_bi();
-- права anon: нет
-- права authenticated: delete, insert, select

-- ======================================================================
-- Таблица kb_nodes
create table kb_nodes (
  id uuid default gen_random_uuid() not null,
  base_id uuid not null,
  parent_id uuid,
  kind text not null,
  title text default ''::text not null,
  description text default ''::text not null,
  sort_order integer,
  path uuid[] default '{}'::uuid[] not null,
  status text default 'draft'::text not null,
  reader_visible boolean default false not null,
  content jsonb,
  content_text text default ''::text not null,
  search tsvector generated always as ((setweight(to_tsvector('russian'::regconfig, COALESCE(title, ''::text)), 'A'::"char") || setweight(to_tsvector('russian'::regconfig, COALESCE(content_text, ''::text)), 'B'::"char"))) stored,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  published_by uuid,
  published_at timestamp with time zone,
  icon text,
  protect text default 'inherit'::text not null,
  feedback_enabled boolean default true not null,
  pager_enabled boolean default true not null,
  author_id uuid,
  access_custom boolean default false not null,
  access_node_id uuid,
  constraint kb_nodes_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_nodes_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_nodes_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_nodes_description_check CHECK (char_length(description) <= 1000),
  constraint kb_nodes_icon_check CHECK (icon IS NULL OR kind = 'folder'::text AND icon ~ '^[a-z0-9-]{1,32}$'::text),
  constraint kb_nodes_kind_check CHECK (kind = ANY (ARRAY['folder'::text, 'article'::text])),
  constraint kb_nodes_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES kb_nodes(id),
  constraint kb_nodes_pkey PRIMARY KEY (id),
  constraint kb_nodes_protect_check CHECK (protect = ANY (ARRAY['inherit'::text, 'on'::text, 'off'::text])),
  constraint kb_nodes_published_by_fkey FOREIGN KEY (published_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_nodes_status_check CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])),
  constraint kb_nodes_title_check CHECK (char_length(title) <= 200),
  constraint kb_nodes_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX kb_nodes_access_node_idx ON public.kb_nodes USING btree (access_node_id) WHERE (access_node_id IS NOT NULL);
CREATE INDEX kb_nodes_parent_idx ON public.kb_nodes USING btree (parent_id);
CREATE INDEX kb_nodes_path_idx ON public.kb_nodes USING gin (path);
CREATE INDEX kb_nodes_search_idx ON public.kb_nodes USING gin (search);
CREATE INDEX kb_nodes_tree_idx ON public.kb_nodes USING btree (base_id, parent_id, sort_order);
-- RLS: включена
create policy "kb_nodes editor write" on kb_nodes for all to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]))
  with check (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]));
create policy "kb_nodes read" on kb_nodes for select to authenticated
  using ((base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])) OR reader_visible AND (access_node_id IS NULL AND (base_id = ANY ((( SELECT auth_kb_grant_base_ids() AS auth_kb_grant_base_ids))::uuid[])) OR (access_node_id = ANY ((( SELECT auth_kb_access_node_ids() AS auth_kb_access_node_ids))::uuid[]))));
CREATE TRIGGER kb_nodes_au AFTER UPDATE ON kb_nodes FOR EACH ROW EXECUTE FUNCTION kb_nodes_au();
CREATE TRIGGER kb_nodes_author_biu BEFORE INSERT OR UPDATE OF author_id ON kb_nodes FOR EACH ROW EXECUTE FUNCTION kb_nodes_author_biu();
CREATE TRIGGER kb_nodes_biu BEFORE INSERT OR UPDATE ON kb_nodes FOR EACH ROW EXECUTE FUNCTION kb_nodes_biu();
CREATE TRIGGER kb_nodes_zaccess_au AFTER UPDATE ON kb_nodes FOR EACH ROW EXECUTE FUNCTION kb_nodes_zaccess_au();
CREATE TRIGGER kb_nodes_zaccess_biu BEFORE INSERT OR UPDATE ON kb_nodes FOR EACH ROW EXECUTE FUNCTION kb_nodes_zaccess_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_ratings
create table kb_ratings (
  id bigint default nextval('kb_ratings_id_seq'::regclass) not null,
  node_id uuid not null,
  base_id uuid not null,
  user_id uuid not null,
  score smallint not null,
  version_at timestamp with time zone not null,
  created_at timestamp with time zone default now() not null,
  rated_at timestamp with time zone default now() not null,
  constraint kb_ratings_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_ratings_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_ratings_node_id_user_id_version_at_key UNIQUE (node_id, user_id, version_at),
  constraint kb_ratings_pkey PRIMARY KEY (id),
  constraint kb_ratings_score_check CHECK (score >= 1 AND score <= 3),
  constraint kb_ratings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX kb_ratings_base_idx ON public.kb_ratings USING btree (base_id, rated_at DESC);
CREATE INDEX kb_ratings_user_idx ON public.kb_ratings USING btree (user_id, node_id);
-- RLS: включена
create policy "kb_ratings read" on kb_ratings for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_read_days
create table kb_read_days (
  node_id uuid not null,
  user_id uuid not null,
  base_id uuid not null,
  day date not null,
  views integer default 0 not null,
  seconds integer default 0 not null,
  constraint kb_read_days_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_read_days_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_read_days_pkey PRIMARY KEY (node_id, user_id, day),
  constraint kb_read_days_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX kb_read_days_base_day_idx ON public.kb_read_days USING btree (base_id, day);
CREATE INDEX kb_read_days_user_idx ON public.kb_read_days USING btree (user_id, day);
-- RLS: включена
create policy "kb_read_days read" on kb_read_days for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_reads
create table kb_reads (
  node_id uuid not null,
  user_id uuid not null,
  base_id uuid not null,
  first_read_at timestamp with time zone default now() not null,
  last_read_at timestamp with time zone default now() not null,
  read_count integer default 1 not null,
  read_published_at timestamp with time zone,
  seconds integer default 0 not null,
  max_scroll smallint default 0 not null,
  completed_at timestamp with time zone,
  constraint kb_reads_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_reads_max_scroll_check CHECK (max_scroll >= 0 AND max_scroll <= 100),
  constraint kb_reads_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_reads_pkey PRIMARY KEY (node_id, user_id),
  constraint kb_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX kb_reads_base_idx ON public.kb_reads USING btree (base_id);
CREATE INDEX kb_reads_user_idx ON public.kb_reads USING btree (user_id, last_read_at DESC);
-- RLS: включена
create policy "kb_reads read" on kb_reads for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[])));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_revisions
create table kb_revisions (
  id uuid default gen_random_uuid() not null,
  node_id uuid not null,
  base_id uuid not null,
  title text not null,
  content jsonb,
  published_by uuid,
  published_at timestamp with time zone default now() not null,
  constraint kb_revisions_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_revisions_node_id_fkey FOREIGN KEY (node_id) REFERENCES kb_nodes(id) ON DELETE CASCADE,
  constraint kb_revisions_pkey PRIMARY KEY (id),
  constraint kb_revisions_published_by_fkey FOREIGN KEY (published_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX kb_revisions_base_idx ON public.kb_revisions USING btree (base_id);
CREATE INDEX kb_revisions_node_idx ON public.kb_revisions USING btree (node_id, published_at DESC);
-- RLS: включена
create policy "kb_revisions editor read" on kb_revisions for select to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_search_log
create table kb_search_log (
  id bigint default nextval('kb_search_log_id_seq'::regclass) not null,
  base_id uuid not null,
  user_id uuid,
  query text not null,
  in_folder boolean default false not null,
  results integer default 0 not null,
  clicked_node_id uuid,
  created_at timestamp with time zone default now() not null,
  constraint kb_search_log_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_search_log_clicked_node_id_fkey FOREIGN KEY (clicked_node_id) REFERENCES kb_nodes(id) ON DELETE SET NULL,
  constraint kb_search_log_pkey PRIMARY KEY (id),
  constraint kb_search_log_query_check CHECK (char_length(query) >= 1 AND char_length(query) <= 200),
  constraint kb_search_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX kb_search_log_base_idx ON public.kb_search_log USING btree (base_id, created_at);
-- RLS: включена
create policy "kb_search_log read" on kb_search_log for select to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица kb_tags
create table kb_tags (
  id uuid default gen_random_uuid() not null,
  base_id uuid not null,
  name text not null,
  created_by uuid default auth.uid(),
  created_at timestamp with time zone default now() not null,
  color text,
  constraint kb_tags_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_tags_color_check CHECK (color = ANY (palette_colors())),
  constraint kb_tags_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_tags_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 40),
  constraint kb_tags_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX kb_tags_base_name_key ON public.kb_tags USING btree (base_id, lower(name));
-- RLS: включена
create policy "kb_tags editor write" on kb_tags for all to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]))
  with check (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]));
create policy "kb_tags read" on kb_tags for select to authenticated
  using (base_id = ANY ((( SELECT auth_kb_view_base_ids() AS auth_kb_view_base_ids))::uuid[]));
CREATE TRIGGER kb_tags_biu BEFORE INSERT OR UPDATE ON kb_tags FOR EACH ROW EXECUTE FUNCTION kb_tags_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_templates
create table kb_templates (
  id uuid default gen_random_uuid() not null,
  title text not null,
  description text default ''::text not null,
  content jsonb not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  constraint kb_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_templates_description_check CHECK (char_length(description) <= 300),
  constraint kb_templates_pkey PRIMARY KEY (id),
  constraint kb_templates_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 120),
  constraint kb_templates_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
-- RLS: включена
create policy "kb_templates editor" on kb_templates for all to authenticated
  using (( SELECT auth_kb_is_editor() AS auth_kb_is_editor))
  with check (( SELECT auth_kb_is_editor() AS auth_kb_is_editor));
CREATE TRIGGER kb_templates_ad AFTER DELETE ON kb_templates FOR EACH ROW EXECUTE FUNCTION kb_templates_ad();
CREATE TRIGGER kb_templates_biu BEFORE INSERT OR UPDATE ON kb_templates FOR EACH ROW EXECUTE FUNCTION kb_templates_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица kb_trash
create table kb_trash (
  id uuid default gen_random_uuid() not null,
  base_id uuid not null,
  root_id uuid not null,
  parent_id uuid,
  kind text not null,
  title text not null,
  articles_count integer default 0 not null,
  payload jsonb not null,
  deleted_by uuid,
  deleted_at timestamp with time zone default now() not null,
  purge_after timestamp with time zone default (now() + '30 days'::interval) not null,
  constraint kb_trash_base_id_fkey FOREIGN KEY (base_id) REFERENCES kb_bases(id) ON DELETE CASCADE,
  constraint kb_trash_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint kb_trash_pkey PRIMARY KEY (id)
);
CREATE INDEX kb_trash_base_idx ON public.kb_trash USING btree (base_id, deleted_at DESC);
CREATE INDEX kb_trash_purge_idx ON public.kb_trash USING btree (purge_after);
-- RLS: включена
create policy "kb_trash editor read" on kb_trash for select to authenticated
  using (base_id = ANY ((( SELECT auth_kb_edit_base_ids() AS auth_kb_edit_base_ids))::uuid[]));
CREATE TRIGGER kb_trash_access_ad AFTER DELETE ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_access_ad();
CREATE TRIGGER kb_trash_access_bi BEFORE INSERT ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_access_bi();
CREATE TRIGGER kb_trash_ad AFTER DELETE ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_ad();
CREATE TRIGGER kb_trash_author_ad AFTER DELETE ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_author_ad();
CREATE TRIGGER kb_trash_tags_ad AFTER DELETE ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_tags_ad();
CREATE TRIGGER kb_trash_tags_bi BEFORE INSERT ON kb_trash FOR EACH ROW EXECUTE FUNCTION kb_trash_tags_bi();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица mcp_auth_codes
create table mcp_auth_codes (
  code_hash text not null,
  user_id uuid not null,
  client_id text not null,
  client_name text not null,
  redirect_uri text not null,
  code_challenge text not null,
  resource text,
  sections text[] not null,
  can_write boolean not null,
  compact boolean default false not null,
  created_at timestamp with time zone default now() not null,
  expires_at timestamp with time zone not null,
  used_at timestamp with time zone,
  connection_id uuid,
  constraint mcp_auth_codes_client_id_fkey FOREIGN KEY (client_id) REFERENCES mcp_clients(id) ON DELETE CASCADE,
  constraint mcp_auth_codes_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES mcp_connections(id) ON DELETE SET NULL,
  constraint mcp_auth_codes_pkey PRIMARY KEY (code_hash),
  constraint mcp_auth_codes_sections_check CHECK (sections <@ mcp_sections()),
  constraint mcp_auth_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX mcp_auth_codes_expires_idx ON public.mcp_auth_codes USING btree (expires_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица mcp_calls
create table mcp_calls (
  id bigint generated always as identity not null,
  connection_id uuid not null,
  user_id uuid not null,
  tool text not null,
  ok boolean not null,
  error text,
  ms integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  subject text,
  constraint mcp_calls_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES mcp_connections(id) ON DELETE CASCADE,
  constraint mcp_calls_pkey PRIMARY KEY (id),
  constraint mcp_calls_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX mcp_calls_connection_idx ON public.mcp_calls USING btree (connection_id, id DESC);
CREATE INDEX mcp_calls_created_idx ON public.mcp_calls USING btree (created_at);
CREATE INDEX mcp_calls_user_idx ON public.mcp_calls USING btree (user_id, id DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица mcp_clients
create table mcp_clients (
  id text not null,
  kind text not null,
  name text not null,
  redirect_uris text[] not null,
  metadata jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  fetched_at timestamp with time zone default now() not null,
  last_used_at timestamp with time zone,
  constraint mcp_clients_id_check CHECK (char_length(id) >= 8 AND char_length(id) <= 500),
  constraint mcp_clients_kind_check CHECK (kind = ANY (ARRAY['dcr'::text, 'cimd'::text])),
  constraint mcp_clients_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 200),
  constraint mcp_clients_pkey PRIMARY KEY (id),
  constraint mcp_clients_redirects_check CHECK (cardinality(redirect_uris) >= 1 AND cardinality(redirect_uris) <= 20)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица mcp_connections
create table mcp_connections (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  kind text not null,
  client_id text,
  name text not null,
  redirect_host text,
  sections text[] not null,
  can_write boolean default true not null,
  compact boolean default false not null,
  resource text,
  created_at timestamp with time zone default now() not null,
  last_used_at timestamp with time zone,
  calls_count bigint default 0 not null,
  expires_at timestamp with time zone,
  revoked_at timestamp with time zone,
  revoked_by uuid,
  constraint mcp_connections_client_id_fkey FOREIGN KEY (client_id) REFERENCES mcp_clients(id) ON DELETE SET NULL,
  constraint mcp_connections_kind_check CHECK (kind = ANY (ARRAY['oauth'::text, 'key'::text])),
  constraint mcp_connections_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 200),
  constraint mcp_connections_pkey PRIMARY KEY (id),
  constraint mcp_connections_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint mcp_connections_sections_check CHECK (sections <@ mcp_sections()),
  constraint mcp_connections_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX mcp_connections_user_idx ON public.mcp_connections USING btree (user_id, created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица mcp_tokens
create table mcp_tokens (
  hash text not null,
  connection_id uuid not null,
  kind text not null,
  created_at timestamp with time zone default now() not null,
  expires_at timestamp with time zone,
  replaced_at timestamp with time zone,
  constraint mcp_tokens_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES mcp_connections(id) ON DELETE CASCADE,
  constraint mcp_tokens_kind_check CHECK (kind = ANY (ARRAY['access'::text, 'refresh'::text, 'key'::text])),
  constraint mcp_tokens_pkey PRIMARY KEY (hash)
);
CREATE INDEX mcp_tokens_connection_idx ON public.mcp_tokens USING btree (connection_id);
CREATE INDEX mcp_tokens_expires_idx ON public.mcp_tokens USING btree (expires_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица member_profiles
create table member_profiles (
  user_id uuid not null,
  primary_goal fitness_goal,
  goal_motivation text,
  target_timeframe target_timeframe,
  desired_frequency smallint,
  experience_level experience_level,
  current_weekly_activity smallint,
  tried_group_hiit boolean,
  health_flags text[] default '{}'::text[] not null,
  health_notes text,
  height_cm smallint,
  weight_kg numeric(5,1),
  birth_year smallint,
  gender member_gender,
  preferred_times text[] default '{}'::text[] not null,
  referral_source text,
  onboarding_completed_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  goal_other text,
  birth_date date,
  constraint member_profiles_goal_other_len CHECK (goal_other IS NULL OR char_length(goal_other) <= 500),
  constraint member_profiles_pkey PRIMARY KEY (user_id),
  constraint member_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "member_profiles network staff read" on member_profiles for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.user_id = member_profiles.user_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
create policy "own_profile_insert" on member_profiles for insert to authenticated
  with check (auth.uid() = user_id);
create policy "own_profile_select" on member_profiles for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)));
create policy "own_profile_update" on member_profiles for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
create policy "staff_read_profiles" on member_profiles for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.user_id = member_profiles.user_id AND (c.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))));
CREATE TRIGGER member_profiles_fill_calories_aiu AFTER INSERT OR UPDATE OF weight_kg ON member_profiles FOR EACH ROW EXECUTE FUNCTION member_profiles_fill_calories();
CREATE TRIGGER member_profiles_updated_at BEFORE UPDATE ON member_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица membership_freezes
create table membership_freezes (
  id uuid default gen_random_uuid() not null,
  client_membership_id uuid not null,
  studio_id uuid not null,
  started_at date default CURRENT_DATE not null,
  ends_at date not null,
  days integer not null,
  reason text,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint membership_freezes_client_membership_id_fkey FOREIGN KEY (client_membership_id) REFERENCES client_memberships(id) ON DELETE CASCADE,
  constraint membership_freezes_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint membership_freezes_days_check CHECK (days > 0),
  constraint membership_freezes_pkey PRIMARY KEY (id),
  constraint membership_freezes_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX membership_freezes_cm_idx ON public.membership_freezes USING btree (client_membership_id);
-- RLS: включена
create policy "membership_freezes studio rw" on membership_freezes for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица memberships
create table memberships (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  created_at timestamp with time zone default now() not null,
  freeze_days_allowed integer default 0 not null,
  name text,
  description text,
  benefits text[] default '{}'::text[] not null,
  visits_count integer,
  duration_days integer,
  auto_renew boolean default false not null,
  installment_enabled boolean default false not null,
  price numeric(12,2) default 0 not null,
  is_active boolean default true not null,
  cover_url text,
  for_couple boolean default false not null,
  kind text default 'package'::text not null,
  max_payments smallint default 1 not null,
  personal_count integer default 0 not null,
  sort_order integer default 0 not null,
  tag_text text,
  tag_style text,
  gift_text text,
  translations jsonb default '{}'::jsonb not null,
  diagnostics_count integer default 0 not null,
  full_price numeric(10,2),
  savings_amount numeric(10,2),
  price_per_class numeric(10,2),
  constraint memberships_carryover_terms_check CHECK (kind <> 'carryover'::text OR price = 0::numeric AND max_payments = 1 AND NOT is_active AND visits_count IS NULL AND duration_days IS NULL AND personal_count = 0 AND diagnostics_count = 0),
  constraint memberships_diagnostics_count_check CHECK (diagnostics_count >= 0),
  constraint memberships_freeze_days_allowed_check CHECK (freeze_days_allowed >= 0),
  constraint memberships_full_price_check CHECK (full_price IS NULL OR full_price >= 0::numeric),
  constraint memberships_kind_check CHECK (kind = ANY (ARRAY['package'::text, 'trial'::text, 'personal'::text, 'single'::text, 'carryover'::text])),
  constraint memberships_max_payments_check CHECK (max_payments >= 1 AND max_payments <= 12),
  constraint memberships_personal_count_check CHECK (personal_count >= 0),
  constraint memberships_pkey PRIMARY KEY (id),
  constraint memberships_price_per_class_check CHECK (price_per_class IS NULL OR price_per_class >= 0::numeric),
  constraint memberships_savings_amount_check CHECK (savings_amount IS NULL OR savings_amount >= 0::numeric),
  constraint memberships_single_terms_check CHECK (kind <> 'single'::text OR visits_count = 1 AND personal_count = 0 AND diagnostics_count = 0 AND duration_days = 30 AND max_payments = 1),
  constraint memberships_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint memberships_tag_style_check CHECK (tag_style IS NULL OR (tag_style = ANY (ARRAY['soft'::text, 'bright'::text]))),
  constraint memberships_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX memberships_studio_id_idx ON public.memberships USING btree (studio_id);
CREATE INDEX memberships_studio_id_idx1 ON public.memberships USING btree (studio_id);
CREATE INDEX memberships_studio_id_idx2 ON public.memberships USING btree (studio_id);
CREATE INDEX memberships_studio_idx ON public.memberships USING btree (studio_id);
CREATE INDEX memberships_studio_sort_idx ON public.memberships USING btree (studio_id, sort_order);
-- RLS: включена
create policy "memberships client browse" on memberships for select to authenticated
  using (is_active AND (studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[])));
create policy "memberships client held" on memberships for select to authenticated
  using (id = ANY ((( SELECT auth_held_membership_ids() AS auth_held_membership_ids))::uuid[]));
create policy "memberships studio select" on memberships for select to authenticated
  using (studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)));
create policy "memberships trainer write" on memberships for all to authenticated
  using (studio_id = ANY ((( SELECT auth_catalog_studio_ids() AS auth_catalog_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_catalog_studio_ids() AS auth_catalog_studio_ids))::uuid[]));
CREATE TRIGGER memberships_carryover_kind_guard_bu BEFORE UPDATE OF kind ON memberships FOR EACH ROW EXECUTE FUNCTION memberships_carryover_kind_guard();
CREATE TRIGGER memberships_files_purge_aud AFTER DELETE OR UPDATE OF cover_url ON memberships FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('memberships-media', 'cover_url');
CREATE TRIGGER trg_memberships_packages_no_autorenew BEFORE INSERT OR UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION memberships_packages_no_autorenew();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица messenger_accounts
create table messenger_accounts (
  id uuid default gen_random_uuid() not null,
  messenger text not null,
  external_user_id text not null,
  external_chat_id text not null,
  user_id uuid not null,
  username text,
  display_name text,
  linked_via text not null,
  blocked_at timestamp with time zone,
  linked_at timestamp with time zone default now() not null,
  last_seen_at timestamp with time zone,
  bot_id uuid not null,
  constraint chat_bridge_accounts_display_name_check CHECK (display_name IS NULL OR char_length(display_name) <= 200),
  constraint chat_bridge_accounts_external_chat_id_check CHECK (char_length(external_chat_id) >= 1 AND char_length(external_chat_id) <= 64),
  constraint chat_bridge_accounts_external_user_id_check CHECK (char_length(external_user_id) >= 1 AND char_length(external_user_id) <= 64),
  constraint chat_bridge_accounts_linked_via_check CHECK (linked_via = ANY (ARRAY['link'::text, 'email'::text, 'login'::text])),
  constraint chat_bridge_accounts_messenger_check CHECK (messenger = ANY (ARRAY['telegram'::text, 'max'::text])),
  constraint chat_bridge_accounts_pkey PRIMARY KEY (id),
  constraint chat_bridge_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint chat_bridge_accounts_username_check CHECK (username IS NULL OR char_length(username) <= 100),
  constraint messenger_accounts_bot_external_key UNIQUE (bot_id, external_user_id),
  constraint messenger_accounts_bot_fkey FOREIGN KEY (bot_id, messenger) REFERENCES messenger_bots(id, messenger) ON DELETE CASCADE,
  constraint messenger_accounts_bot_user_key UNIQUE (bot_id, user_id)
);
CREATE INDEX messenger_accounts_user_idx ON public.messenger_accounts USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица messenger_bots
create table messenger_bots (
  messenger text not null,
  enabled boolean default false not null,
  token_cipher text,
  gateway_url text,
  gateway_secret_cipher text,
  webhook_secret_hash text,
  external_id text,
  bot_username text,
  bot_name text,
  poll_offset bigint,
  lease_owner text,
  lease_until timestamp with time zone,
  last_ok_at timestamp with time zone,
  last_error text,
  last_error_at timestamp with time zone,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  id uuid default gen_random_uuid() not null,
  title text,
  for_notifications boolean default false not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  constraint chat_bridge_bots_gateway_url_check CHECK (gateway_url IS NULL OR gateway_url ~ '^https://[^\s]+$'::text),
  constraint chat_bridge_bots_messenger_check CHECK (messenger = ANY (ARRAY['telegram'::text, 'max'::text])),
  constraint chat_bridge_bots_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint messenger_bots_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint messenger_bots_id_messenger_key UNIQUE (id, messenger),
  constraint messenger_bots_pkey PRIMARY KEY (id),
  constraint messenger_bots_title_check CHECK (title IS NULL OR char_length(title) >= 1 AND char_length(title) <= 100)
);
CREATE UNIQUE INDEX messenger_bots_external_uidx ON public.messenger_bots USING btree (messenger, external_id) WHERE (external_id IS NOT NULL);
CREATE UNIQUE INDEX messenger_bots_notifications_uidx ON public.messenger_bots USING btree (messenger) WHERE for_notifications;
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица messenger_deliveries
create table messenger_deliveries (
  id bigint generated always as identity not null,
  notif_id uuid,
  account_id uuid not null,
  user_id uuid not null,
  kind text not null,
  title text not null,
  body text,
  url text,
  silent boolean default false not null,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  next_at timestamp with time zone default now() not null,
  lease_until timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  sent_at timestamp with time zone,
  constraint messenger_deliveries_account_id_fkey FOREIGN KEY (account_id) REFERENCES messenger_accounts(id) ON DELETE CASCADE,
  constraint messenger_deliveries_notif_id_fkey FOREIGN KEY (notif_id) REFERENCES notif_items(id) ON DELETE SET NULL,
  constraint messenger_deliveries_pkey PRIMARY KEY (id),
  constraint messenger_deliveries_status_check CHECK (status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text])),
  constraint messenger_deliveries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX messenger_deliveries_account_idx ON public.messenger_deliveries USING btree (account_id);
CREATE INDEX messenger_deliveries_due_idx ON public.messenger_deliveries USING btree (next_at, id) WHERE (status = 'pending'::text);
CREATE INDEX messenger_deliveries_notif_idx ON public.messenger_deliveries USING btree (notif_id) WHERE (notif_id IS NOT NULL);
CREATE INDEX messenger_deliveries_user_idx ON public.messenger_deliveries USING btree (user_id, created_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица messenger_dialogs
create table messenger_dialogs (
  messenger text not null,
  external_user_id text not null,
  external_chat_id text not null,
  step text not null,
  email text,
  user_id uuid,
  code_hash text,
  code_sent_at timestamp with time zone,
  codes_sent integer default 0 not null,
  login text,
  attempts integer default 0 not null,
  expires_at timestamp with time zone default (now() + '00:30:00'::interval) not null,
  updated_at timestamp with time zone default now() not null,
  bot_id uuid not null,
  constraint chat_bridge_dialogs_messenger_check CHECK (messenger = ANY (ARRAY['telegram'::text, 'max'::text])),
  constraint chat_bridge_dialogs_step_check CHECK (step = ANY (ARRAY['email'::text, 'code'::text, 'login'::text, 'password'::text])),
  constraint chat_bridge_dialogs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint messenger_dialogs_bot_fkey FOREIGN KEY (bot_id, messenger) REFERENCES messenger_bots(id, messenger) ON DELETE CASCADE,
  constraint messenger_dialogs_pkey PRIMARY KEY (bot_id, external_user_id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица messenger_inbox
create table messenger_inbox (
  id bigint generated always as identity not null,
  messenger text not null,
  update_key text not null,
  payload jsonb not null,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  next_at timestamp with time zone default now() not null,
  lease_until timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  bot_id uuid not null,
  constraint chat_bridge_inbox_messenger_check CHECK (messenger = ANY (ARRAY['telegram'::text, 'max'::text])),
  constraint chat_bridge_inbox_pkey PRIMARY KEY (id),
  constraint chat_bridge_inbox_status_check CHECK (status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text])),
  constraint chat_bridge_inbox_update_key_check CHECK (char_length(update_key) >= 1 AND char_length(update_key) <= 200),
  constraint messenger_inbox_bot_fkey FOREIGN KEY (bot_id, messenger) REFERENCES messenger_bots(id, messenger) ON DELETE CASCADE,
  constraint messenger_inbox_bot_key UNIQUE (bot_id, update_key)
);
CREATE INDEX messenger_inbox_due_idx ON public.messenger_inbox USING btree (next_at, id) WHERE (status = 'pending'::text);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица messenger_link_tokens
create table messenger_link_tokens (
  token_hash text not null,
  user_id uuid not null,
  messenger text not null,
  expires_at timestamp with time zone not null,
  created_at timestamp with time zone default now() not null,
  bot_id uuid not null,
  constraint chat_bridge_link_tokens_messenger_check CHECK (messenger = ANY (ARRAY['telegram'::text, 'max'::text])),
  constraint chat_bridge_link_tokens_pkey PRIMARY KEY (token_hash),
  constraint chat_bridge_link_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint messenger_link_tokens_bot_fkey FOREIGN KEY (bot_id, messenger) REFERENCES messenger_bots(id, messenger) ON DELETE CASCADE
);
CREATE INDEX messenger_link_tokens_bot_idx ON public.messenger_link_tokens USING btree (bot_id);
CREATE INDEX messenger_link_tokens_user_idx ON public.messenger_link_tokens USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица news
create table news (
  id uuid default gen_random_uuid() not null,
  studio_id uuid,
  position integer default 0 not null,
  image_url text,
  banner_url text,
  title text not null,
  description text,
  full_title text,
  full_text text,
  button_text text,
  button_url text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  studio_ids uuid[] default '{}'::uuid[] not null,
  translations jsonb default '{}'::jsonb not null,
  constraint news_pkey PRIMARY KEY (id),
  constraint news_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint news_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX news_studio_ids_idx ON public.news USING gin (studio_ids);
CREATE INDEX news_studio_position_idx ON public.news USING btree (studio_id, "position");
-- RLS: включена
create policy "news app delete" on news for delete to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "news app insert" on news for insert to authenticated
  with check (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "news app update" on news for update to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_any_studio(auth.uid(), studio_ids))
  with check (has_admin_section(auth.uid(), 'app'::text));
create policy "news public read" on news for select to anon, authenticated
  using (true);
CREATE TRIGGER app_content_studios_guard BEFORE INSERT OR UPDATE OF studio_ids ON news FOR EACH ROW EXECUTE FUNCTION app_content_studios_guard();
CREATE TRIGGER news_files_purge_aud AFTER DELETE OR UPDATE OF image_url, banner_url ON news FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('news-media', 'image_url', 'banner_url');
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица notif_items
create table notif_items (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  kind text not null,
  title text not null,
  body text,
  url text,
  actor_id uuid,
  group_key text,
  count integer default 1 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  read_at timestamp with time zone,
  feed boolean default true not null,
  constraint notif_items_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint notif_items_body_check CHECK (body IS NULL OR char_length(body) <= 1000),
  constraint notif_items_group_key_check CHECK (group_key IS NULL OR char_length(group_key) <= 200),
  constraint notif_items_kind_check CHECK (char_length(kind) >= 1 AND char_length(kind) <= 60),
  constraint notif_items_pkey PRIMARY KEY (id),
  constraint notif_items_title_check CHECK (char_length(title) >= 1 AND char_length(title) <= 300),
  constraint notif_items_url_check CHECK (url IS NULL OR char_length(url) <= 1000 AND url ~~ '/%'::text),
  constraint notif_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX notif_items_feed_idx ON public.notif_items USING btree (user_id, updated_at DESC) WHERE feed;
CREATE INDEX notif_items_feed_unread_idx ON public.notif_items USING btree (user_id) WHERE ((read_at IS NULL) AND feed);
CREATE UNIQUE INDEX notif_items_group_uidx ON public.notif_items USING btree (user_id, group_key) WHERE ((read_at IS NULL) AND (group_key IS NOT NULL));
CREATE INDEX notif_items_unread_idx ON public.notif_items USING btree (user_id) WHERE (read_at IS NULL);
CREATE INDEX notif_items_user_idx ON public.notif_items USING btree (user_id, updated_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица nps_responses
create table nps_responses (
  id uuid default gen_random_uuid() not null,
  score integer not null,
  client_name text,
  comment text,
  language text default 'ru'::text,
  survey_type text default 'general'::text not null,
  handled boolean default false not null,
  created_at timestamp with time zone default now() not null,
  studio_id uuid,
  user_id uuid,
  client_id uuid,
  read_at timestamp with time zone,
  read_by uuid,
  read_by_name text,
  constraint nps_responses_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  constraint nps_responses_pkey PRIMARY KEY (id),
  constraint nps_responses_read_by_fkey FOREIGN KEY (read_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint nps_responses_score_check CHECK (score >= 0 AND score <= 10),
  constraint nps_responses_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint nps_responses_survey_type_check CHECK (survey_type = ANY (ARRAY['first_lessons'::text, 'first_month'::text, 'before_renewal'::text, 'after_return'::text, 'general'::text])),
  constraint nps_responses_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX nps_responses_client_idx ON public.nps_responses USING btree (client_id);
CREATE INDEX nps_responses_created_idx ON public.nps_responses USING btree (created_at DESC);
CREATE INDEX nps_responses_studio_created_idx ON public.nps_responses USING btree (studio_id, created_at DESC);
CREATE INDEX nps_responses_type_idx ON public.nps_responses USING btree (survey_type);
CREATE INDEX nps_responses_unread_idx ON public.nps_responses USING btree (studio_id) WHERE (read_at IS NULL);
-- RLS: включена
create policy "nps staff delete" on nps_responses for delete to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "nps staff insert" on nps_responses for insert to authenticated
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "nps staff select" on nps_responses for select to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
create policy "nps staff update" on nps_responses for update to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text])
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
CREATE TRIGGER nps_responses_club_shell_ad AFTER DELETE ON nps_responses REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER nps_responses_club_shell_ai AFTER INSERT ON nps_responses REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER nps_responses_club_shell_au AFTER UPDATE ON nps_responses REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION club_counts_shell_aiud();
CREATE TRIGGER nps_responses_read_biu BEFORE INSERT OR UPDATE ON nps_responses FOR EACH ROW EXECUTE FUNCTION nps_responses_read_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью nps_responses_list
-- настройки: security_invoker=true
create view nps_responses_list as
 SELECT n.id,
    n.studio_id,
    n.score,
    n.client_name,
    n.comment,
    n.survey_type,
    n.handled,
    n.created_at,
    n.client_id,
    n.read_at,
    n.read_by_name,
    n.read_at IS NOT NULL AS is_read,
        CASE
            WHEN n.score >= 9 THEN 2
            WHEN n.score >= 7 THEN 1
            ELSE 0
        END AS category,
        CASE n.survey_type
            WHEN 'general'::text THEN 1
            WHEN 'first_lessons'::text THEN 2
            WHEN 'first_month'::text THEN 3
            WHEN 'before_renewal'::text THEN 4
            WHEN 'after_return'::text THEN 5
            ELSE 6
        END AS survey_rank,
    st.name AS studio_name
   FROM nps_responses n
     LEFT JOIN studios st ON st.id = n.studio_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица nps_survey_prompts
create table nps_survey_prompts (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  survey_type text not null,
  occasion text not null,
  client_id uuid,
  studio_id uuid,
  shown_at timestamp with time zone default now() not null,
  closed_at timestamp with time zone,
  answered_at timestamp with time zone,
  response_id uuid,
  constraint nps_survey_prompts_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  constraint nps_survey_prompts_pkey PRIMARY KEY (id),
  constraint nps_survey_prompts_response_id_fkey FOREIGN KEY (response_id) REFERENCES nps_responses(id) ON DELETE SET NULL,
  constraint nps_survey_prompts_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE SET NULL,
  constraint nps_survey_prompts_survey_type_check CHECK (survey_type = ANY (ARRAY['first_lessons'::text, 'first_month'::text, 'before_renewal'::text, 'after_return'::text])),
  constraint nps_survey_prompts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint nps_survey_prompts_user_id_survey_type_occasion_key UNIQUE (user_id, survey_type, occasion)
);
CREATE INDEX nps_survey_prompts_studio_idx ON public.nps_survey_prompts USING btree (studio_id, survey_type);
CREATE INDEX nps_survey_prompts_user_shown_idx ON public.nps_survey_prompts USING btree (user_id, shown_at DESC);
-- RLS: включена
create policy "nps prompts staff select" on nps_survey_prompts for select to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) OR studio_id IS NULL AND (( SELECT auth_access_rights() AS auth_access_rights)) @> ARRAY['portal.admin'::text]);
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица org_brands
create table org_brands (
  id uuid default gen_random_uuid() not null,
  name text not null,
  short_name text,
  color text,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint org_brands_color_check CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'::text),
  constraint org_brands_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 80),
  constraint org_brands_pkey PRIMARY KEY (id),
  constraint org_brands_short_name_check CHECK (short_name IS NULL OR char_length(short_name) <= 12)
);
CREATE UNIQUE INDEX org_brands_name_uidx ON public.org_brands USING btree (lower(btrim(name)));
-- RLS: включена
create policy "org_brands read" on org_brands for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица org_positions
create table org_positions (
  id uuid default gen_random_uuid() not null,
  name text not null,
  description text,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint org_positions_description_check CHECK (description IS NULL OR char_length(description) <= 1000),
  constraint org_positions_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 120),
  constraint org_positions_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX org_positions_name_uidx ON public.org_positions USING btree (lower(btrim(name)));
-- RLS: включена
create policy "org_positions read" on org_positions for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица org_unit_members
create table org_unit_members (
  unit_id uuid not null,
  user_id uuid not null,
  member_role text default 'member'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint org_unit_members_member_role_check CHECK (member_role = ANY (ARRAY['head'::text, 'deputy'::text, 'member'::text])),
  constraint org_unit_members_pkey PRIMARY KEY (unit_id, user_id),
  constraint org_unit_members_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint org_unit_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE
);
CREATE INDEX org_unit_members_user_idx ON public.org_unit_members USING btree (user_id);
-- RLS: включена
create policy "org_unit_members read" on org_unit_members for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user));
CREATE TRIGGER chat_sources_resync_aiud AFTER INSERT OR DELETE OR UPDATE ON org_unit_members FOR EACH STATEMENT EXECUTE FUNCTION chat_sources_resync_units();
CREATE TRIGGER org_unit_members_mark_aiud AFTER INSERT OR DELETE OR UPDATE ON org_unit_members FOR EACH ROW EXECUTE FUNCTION org_unit_members_mark();
CREATE TRIGGER task_projects_units_resync_aiud AFTER INSERT OR DELETE OR UPDATE ON org_unit_members FOR EACH STATEMENT EXECUTE FUNCTION task_projects_units_resync();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица org_units
create table org_units (
  id uuid default gen_random_uuid() not null,
  parent_id uuid,
  name text not null,
  description text,
  sort_order integer default 0 not null,
  path uuid[] default '{}'::uuid[] not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  constraint org_units_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint org_units_description_check CHECK (description IS NULL OR char_length(description) <= 1000),
  constraint org_units_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 120),
  constraint org_units_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES org_units(id) ON DELETE RESTRICT,
  constraint org_units_pkey PRIMARY KEY (id)
);
CREATE INDEX org_units_parent_idx ON public.org_units USING btree (parent_id, sort_order);
CREATE INDEX org_units_path_idx ON public.org_units USING gin (path);
-- RLS: включена
create policy "org_units read" on org_units for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user));
CREATE TRIGGER chat_sources_resync_units_au AFTER UPDATE OF parent_id, path ON org_units FOR EACH STATEMENT EXECUTE FUNCTION chat_sources_resync_units();
CREATE TRIGGER org_units_au AFTER UPDATE ON org_units FOR EACH ROW EXECUTE FUNCTION org_units_au();
CREATE TRIGGER org_units_biu BEFORE INSERT OR UPDATE ON org_units FOR EACH ROW EXECUTE FUNCTION org_units_biu();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица other_sales
create table other_sales (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  item_id uuid,
  item_kind text not null,
  item_name text not null,
  client_id uuid,
  admin_id uuid,
  admin_name text,
  quantity integer default 1 not null,
  unit_price numeric(12,2) default 0 not null,
  total_amount numeric(12,2) default 0 not null,
  comment text,
  sold_at date default CURRENT_DATE not null,
  created_at timestamp with time zone default now() not null,
  payment_method payment_method,
  acquirer text,
  transaction_id text,
  acquirer_fee numeric(12,2) default 0 not null,
  fiscal_receipt_id text,
  discount_amount numeric(12,2) default 0 not null,
  promo_code_id uuid,
  seller_id uuid,
  constraint other_sales_acquirer_fee_check CHECK (acquirer_fee >= 0::numeric),
  constraint other_sales_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint other_sales_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  constraint other_sales_discount_amount_check CHECK (discount_amount >= 0::numeric),
  constraint other_sales_item_id_fkey FOREIGN KEY (item_id) REFERENCES sale_items(id) ON DELETE SET NULL,
  constraint other_sales_item_kind_check CHECK (item_kind = ANY (ARRAY['service'::text, 'product'::text])),
  constraint other_sales_pkey PRIMARY KEY (id),
  constraint other_sales_promo_code_id_fkey FOREIGN KEY (promo_code_id) REFERENCES promo_codes(id) ON DELETE SET NULL,
  constraint other_sales_quantity_check CHECK (quantity > 0),
  constraint other_sales_seller_id_fkey FOREIGN KEY (seller_id) REFERENCES trainers(id) ON DELETE SET NULL,
  constraint other_sales_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint other_sales_total_amount_check CHECK (total_amount >= 0::numeric),
  constraint other_sales_unit_price_check CHECK (unit_price >= 0::numeric)
);
CREATE INDEX other_sales_client_idx ON public.other_sales USING btree (client_id);
CREATE INDEX other_sales_item_idx ON public.other_sales USING btree (item_id);
CREATE INDEX other_sales_studio_sold_idx ON public.other_sales USING btree (studio_id, sold_at DESC);
-- RLS: включена
create policy "other_sales studio rw" on other_sales for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица payroll
create table payroll (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  employee_id uuid not null,
  period_start date not null,
  period_end date not null,
  gross_cents integer default 0 not null,
  net_cents integer default 0 not null,
  notes text,
  created_at timestamp with time zone default now() not null,
  constraint payroll_check CHECK (period_end >= period_start),
  constraint payroll_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  constraint payroll_pkey PRIMARY KEY (id),
  constraint payroll_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX payroll_employee_id_idx ON public.payroll USING btree (employee_id);
CREATE INDEX payroll_employee_id_idx1 ON public.payroll USING btree (employee_id);
CREATE INDEX payroll_employee_id_idx2 ON public.payroll USING btree (employee_id);
CREATE INDEX payroll_studio_id_idx ON public.payroll USING btree (studio_id);
CREATE INDEX payroll_studio_id_idx1 ON public.payroll USING btree (studio_id);
CREATE INDEX payroll_studio_id_idx2 ON public.payroll USING btree (studio_id);
-- RLS: включена
create policy "payroll admin select" on payroll for select to authenticated
  using (has_role(auth.uid(), studio_id, 'admin'::app_role) OR has_role(auth.uid(), studio_id, 'owner'::app_role));
create policy "payroll admin write" on payroll for all to authenticated
  using (has_role(auth.uid(), studio_id, 'admin'::app_role) OR has_role(auth.uid(), studio_id, 'owner'::app_role))
  with check (has_role(auth.uid(), studio_id, 'admin'::app_role) OR has_role(auth.uid(), studio_id, 'owner'::app_role));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица payroll_adjustments
create table payroll_adjustments (
  id uuid default gen_random_uuid() not null,
  trainer_id uuid not null,
  kind text not null,
  amount numeric(10,2) not null,
  adjusted_on date not null,
  reason text not null,
  created_by uuid,
  created_by_name text,
  created_at timestamp with time zone default now() not null,
  constraint payroll_adjustments_amount_check CHECK (amount > 0::numeric),
  constraint payroll_adjustments_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint payroll_adjustments_kind_check CHECK (kind = ANY (ARRAY['bonus'::text, 'deduction'::text])),
  constraint payroll_adjustments_pkey PRIMARY KEY (id),
  constraint payroll_adjustments_reason_check CHECK (btrim(reason) <> ''::text),
  constraint payroll_adjustments_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX payroll_adjustments_date_idx ON public.payroll_adjustments USING btree (adjusted_on);
CREATE INDEX payroll_adjustments_trainer_idx ON public.payroll_adjustments USING btree (trainer_id, adjusted_on);
-- RLS: включена
create policy "payroll_adjustments staff" on payroll_adjustments for all to authenticated
  using (can_manage_employee(auth.uid(), trainer_id))
  with check (can_manage_employee(auth.uid(), trainer_id));
CREATE TRIGGER payroll_adjustments_stamp_bi BEFORE INSERT ON payroll_adjustments FOR EACH ROW EXECUTE FUNCTION payroll_adjustments_stamp();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица payroll_payouts
create table payroll_payouts (
  trainer_id uuid not null,
  period_start date not null,
  period_end date not null,
  amount numeric(12,2) not null,
  paid_at timestamp with time zone default now() not null,
  paid_by uuid,
  paid_by_name text,
  constraint payroll_payouts_check CHECK (period_end >= period_start),
  constraint payroll_payouts_paid_by_fkey FOREIGN KEY (paid_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint payroll_payouts_pkey PRIMARY KEY (trainer_id, period_start, period_end),
  constraint payroll_payouts_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX payroll_payouts_period_idx ON public.payroll_payouts USING btree (period_start, period_end);
-- RLS: включена
create policy "payroll_payouts staff" on payroll_payouts for all to authenticated
  using (can_manage_employee(auth.uid(), trainer_id))
  with check (can_manage_employee(auth.uid(), trainer_id));
CREATE TRIGGER payroll_payouts_stamp_biu BEFORE INSERT OR UPDATE ON payroll_payouts FOR EACH ROW EXECUTE FUNCTION payroll_payouts_stamp();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица people_absences
create table people_absences (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  kind text not null,
  starts_on date not null,
  ends_on date not null,
  note text,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint people_absences_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint people_absences_dates_check CHECK (ends_on >= starts_on AND (ends_on - starts_on) <= 366),
  constraint people_absences_kind_check CHECK (kind = ANY (ARRAY['vacation'::text, 'sick'::text, 'trip'::text, 'dayoff'::text, 'other'::text])),
  constraint people_absences_note_check CHECK (note IS NULL OR char_length(note) <= 200),
  constraint people_absences_pkey PRIMARY KEY (id),
  constraint people_absences_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX people_absences_dates_idx ON public.people_absences USING btree (ends_on, starts_on);
CREATE INDEX people_absences_user_idx ON public.people_absences USING btree (user_id, ends_on);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица people_birthday_log
create table people_birthday_log (
  recipient_id uuid not null,
  birthday_user_id uuid not null,
  year integer not null,
  constraint people_birthday_log_birthday_user_id_fkey FOREIGN KEY (birthday_user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint people_birthday_log_pkey PRIMARY KEY (recipient_id, birthday_user_id, year),
  constraint people_birthday_log_recipient_id_fkey FOREIGN KEY (recipient_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица people_birthdays
create table people_birthdays (
  user_id uuid not null,
  birth_date date not null,
  show_year boolean default false not null,
  updated_by uuid,
  updated_at timestamp with time zone default now() not null,
  constraint people_birthdays_birth_date_check CHECK (birth_date >= '1900-01-01'::date),
  constraint people_birthdays_pkey PRIMARY KEY (user_id),
  constraint people_birthdays_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint people_birthdays_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица people_list_members
create table people_list_members (
  list_id uuid not null,
  user_id uuid not null,
  constraint people_list_members_list_id_fkey FOREIGN KEY (list_id) REFERENCES people_lists(id) ON DELETE CASCADE,
  constraint people_list_members_pkey PRIMARY KEY (list_id, user_id),
  constraint people_list_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX people_list_members_user_idx ON public.people_list_members USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица people_lists
create table people_lists (
  id uuid default gen_random_uuid() not null,
  owner_id uuid not null,
  name text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint people_lists_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 60),
  constraint people_lists_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint people_lists_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX people_lists_owner_name_uidx ON public.people_lists USING btree (owner_id, lower(name));
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица phone_login_attempts
create table phone_login_attempts (
  id bigint default nextval('phone_login_attempts_id_seq'::regclass) not null,
  phone text not null,
  ip text,
  kind text not null,
  created_at timestamp with time zone default now() not null,
  constraint phone_login_attempts_kind_check CHECK (kind = ANY (ARRAY['send'::text, 'check'::text])),
  constraint phone_login_attempts_pkey PRIMARY KEY (id)
);
CREATE INDEX phone_login_attempts_ip_idx ON public.phone_login_attempts USING btree (ip, kind, created_at DESC);
CREATE INDEX phone_login_attempts_phone_idx ON public.phone_login_attempts USING btree (phone, kind, created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_bug_reports
create table portal_bug_reports (
  id uuid default gen_random_uuid() not null,
  user_id uuid,
  author_name text,
  author_email text,
  page_path text not null,
  page_title text,
  message text not null,
  app_version text,
  user_agent text,
  viewport text,
  created_at timestamp with time zone default now() not null,
  resolved_at timestamp with time zone,
  resolved_by uuid,
  resolved_by_name text,
  attachments jsonb default '[]'::jsonb not null,
  status text default 'new'::text not null,
  status_at timestamp with time zone,
  constraint portal_bug_reports_attachments_check CHECK (jsonb_typeof(attachments) = 'array'::text AND jsonb_array_length(attachments) <= 5),
  constraint portal_bug_reports_lengths_check CHECK (char_length(page_path) >= 1 AND char_length(page_path) <= 2000 AND char_length(COALESCE(page_title, ''::text)) <= 300 AND char_length(message) >= 1 AND char_length(message) <= 5000 AND char_length(COALESCE(app_version, ''::text)) <= 40 AND char_length(COALESCE(user_agent, ''::text)) <= 1000 AND char_length(COALESCE(viewport, ''::text)) <= 40),
  constraint portal_bug_reports_pkey PRIMARY KEY (id),
  constraint portal_bug_reports_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint portal_bug_reports_status_check CHECK (status = ANY (ARRAY['new'::text, 'in_progress'::text, 'review'::text, 'done'::text])),
  constraint portal_bug_reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX portal_bug_reports_attachments_idx ON public.portal_bug_reports USING gin (attachments jsonb_path_ops);
CREATE INDEX portal_bug_reports_created_idx ON public.portal_bug_reports USING btree (created_at DESC);
CREATE INDEX portal_bug_reports_status_idx ON public.portal_bug_reports USING btree (status, created_at DESC);
CREATE INDEX portal_bug_reports_user_created_idx ON public.portal_bug_reports USING btree (user_id, created_at DESC);
-- RLS: включена
CREATE TRIGGER portal_bug_reports_files_ad AFTER DELETE ON portal_bug_reports FOR EACH ROW EXECUTE FUNCTION portal_bug_reports_files_ad();
CREATE TRIGGER portal_bug_reports_shell_aiud AFTER INSERT OR DELETE OR UPDATE ON portal_bug_reports FOR EACH STATEMENT EXECUTE FUNCTION portal_bug_reports_shell_aiud();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_email_deliveries
create table portal_email_deliveries (
  id uuid default gen_random_uuid() not null,
  notif_id uuid,
  user_id uuid not null,
  email text not null,
  kind text not null,
  title text not null,
  body text,
  url text,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  claimed_at timestamp with time zone,
  sent_at timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  constraint portal_email_deliveries_body_check CHECK (body IS NULL OR char_length(body) <= 1000),
  constraint portal_email_deliveries_email_check CHECK (char_length(email) >= 3 AND char_length(email) <= 320),
  constraint portal_email_deliveries_kind_check CHECK (char_length(kind) >= 1 AND char_length(kind) <= 60),
  constraint portal_email_deliveries_notif_id_fkey FOREIGN KEY (notif_id) REFERENCES notif_items(id) ON DELETE SET NULL,
  constraint portal_email_deliveries_pkey PRIMARY KEY (id),
  constraint portal_email_deliveries_status_check CHECK (status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text])),
  constraint portal_email_deliveries_title_check CHECK (char_length(title) >= 1 AND char_length(title) <= 300),
  constraint portal_email_deliveries_url_check CHECK (url IS NULL OR char_length(url) <= 1000 AND url ~~ '/%'::text),
  constraint portal_email_deliveries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX portal_email_deliveries_notif_idx ON public.portal_email_deliveries USING btree (notif_id) WHERE (notif_id IS NOT NULL);
CREATE INDEX portal_email_deliveries_queue_idx ON public.portal_email_deliveries USING btree (created_at) WHERE (status = ANY (ARRAY['pending'::text, 'sending'::text]));
CREATE INDEX portal_email_deliveries_user_idx ON public.portal_email_deliveries USING btree (user_id, created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_logins
create table portal_logins (
  user_id uuid not null,
  login text not null,
  password_hash text not null,
  failed_count integer default 0 not null,
  locked_until timestamp with time zone,
  last_login_at timestamp with time zone,
  password_set_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint portal_logins_hash_check CHECK (password_hash ~~ 'scrypt$%'::text),
  constraint portal_logins_login_check CHECK (char_length(login) >= 1 AND char_length(login) <= 100 AND login !~ '\s'::text),
  constraint portal_logins_pkey PRIMARY KEY (user_id),
  constraint portal_logins_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint portal_logins_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX portal_logins_login_key ON public.portal_logins USING btree (lower(login));
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_presence
create table portal_presence (
  user_id uuid not null,
  last_seen_at timestamp with time zone default now() not null,
  last_active_at timestamp with time zone,
  constraint portal_presence_pkey PRIMARY KEY (user_id),
  constraint portal_presence_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_push_deliveries
create table portal_push_deliveries (
  id uuid default gen_random_uuid() not null,
  notif_id uuid not null,
  subscription_id uuid not null,
  user_id uuid not null,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  claimed_at timestamp with time zone,
  sent_at timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  constraint portal_push_deliveries_notif_id_fkey FOREIGN KEY (notif_id) REFERENCES notif_items(id) ON DELETE CASCADE,
  constraint portal_push_deliveries_pkey PRIMARY KEY (id),
  constraint portal_push_deliveries_status_check CHECK (status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text])),
  constraint portal_push_deliveries_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES portal_push_subscriptions(id) ON DELETE CASCADE
);
CREATE INDEX portal_push_deliveries_notif_idx ON public.portal_push_deliveries USING btree (notif_id);
CREATE INDEX portal_push_deliveries_queue_idx ON public.portal_push_deliveries USING btree (created_at) WHERE (status = ANY (ARRAY['pending'::text, 'sending'::text]));
CREATE INDEX portal_push_deliveries_sub_idx ON public.portal_push_deliveries USING btree (subscription_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_push_subscriptions
create table portal_push_subscriptions (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  last_sent_at timestamp with time zone,
  constraint portal_push_subscriptions_endpoint_key UNIQUE (endpoint),
  constraint portal_push_subscriptions_pkey PRIMARY KEY (id),
  constraint portal_push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX portal_push_subscriptions_user_idx ON public.portal_push_subscriptions USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_telemetry
create table portal_telemetry (
  id bigint generated always as identity not null,
  created_at timestamp with time zone default now() not null,
  user_id uuid,
  kind text not null,
  name text not null,
  value real,
  weight smallint default 1 not null,
  route text,
  version text,
  device text,
  detail jsonb,
  constraint portal_telemetry_device_check CHECK (device = ANY (ARRAY['phone'::text, 'desktop'::text])),
  constraint portal_telemetry_kind_check CHECK (kind = ANY (ARRAY['error'::text, 'vital'::text, 'nav'::text, 'rpc'::text])),
  constraint portal_telemetry_lengths_check CHECK (char_length(name) >= 1 AND char_length(name) <= 200 AND char_length(COALESCE(route, ''::text)) <= 120 AND char_length(COALESCE(version, ''::text)) <= 20 AND (detail IS NULL OR pg_column_size(detail) <= 4096)),
  constraint portal_telemetry_pkey PRIMARY KEY (id)
);
CREATE INDEX portal_telemetry_created_idx ON public.portal_telemetry USING btree (created_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_telemetry_quota
create table portal_telemetry_quota (
  user_id uuid not null,
  hour_start timestamp with time zone not null,
  used integer default 0 not null,
  constraint portal_telemetry_quota_pkey PRIMARY KEY (user_id),
  constraint portal_telemetry_quota_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_tz_names
create table portal_tz_names (
  name text not null,
  constraint portal_tz_names_pkey PRIMARY KEY (name)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_user_settings
create table portal_user_settings (
  user_id uuid not null,
  timezone text default 'Europe/Moscow'::text not null,
  workday_end time without time zone default '18:00:00'::time without time zone not null,
  prefs jsonb default '{}'::jsonb not null,
  dnd_until timestamp with time zone,
  quiet_enabled boolean default false not null,
  quiet_from time without time zone default '21:00:00'::time without time zone not null,
  quiet_to time without time zone default '09:00:00'::time without time zone not null,
  quiet_weekends boolean default false not null,
  updated_at timestamp with time zone default now() not null,
  timezone_auto boolean default true not null,
  constraint portal_user_settings_pkey PRIMARY KEY (user_id),
  constraint portal_user_settings_prefs_check CHECK (jsonb_typeof(prefs) = 'object'::text),
  constraint portal_user_settings_tz_check CHECK (char_length(timezone) >= 1 AND char_length(timezone) <= 64),
  constraint portal_user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица portal_users
create table portal_users (
  user_id uuid not null,
  user_type text,
  position_id uuid,
  status text default 'active'::text not null,
  access_until date,
  note text,
  blocked_at timestamp with time zone,
  blocked_by uuid,
  blocked_reason text,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint portal_users_blocked_by_fkey FOREIGN KEY (blocked_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint portal_users_blocked_reason_check CHECK (blocked_reason IS NULL OR char_length(blocked_reason) <= 500),
  constraint portal_users_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint portal_users_note_check CHECK (note IS NULL OR char_length(note) <= 2000),
  constraint portal_users_pkey PRIMARY KEY (user_id),
  constraint portal_users_position_id_fkey FOREIGN KEY (position_id) REFERENCES org_positions(id) ON DELETE SET NULL,
  constraint portal_users_status_check CHECK (status = ANY (ARRAY['active'::text, 'blocked'::text])),
  constraint portal_users_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint portal_users_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint portal_users_user_type_check CHECK (user_type = ANY (ARRAY['hq'::text, 'partner'::text, 'studio'::text, 'contractor'::text, 'service'::text]))
);
CREATE INDEX portal_users_position_idx ON public.portal_users USING btree (position_id);
-- RLS: включена
create policy "portal_users read" on portal_users for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (( SELECT auth_access_rights() AS auth_access_rights)) && ARRAY['users.manage'::text, 'roles.manage'::text, 'audit.view'::text, 'structure.manage'::text]);
CREATE TRIGGER portal_users_mark_aiud AFTER INSERT OR DELETE OR UPDATE ON portal_users FOR EACH ROW EXECUTE FUNCTION portal_users_mark();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица portal_worker_kicks
create table portal_worker_kicks (
  key text not null,
  requested_at timestamp with time zone default now() not null,
  constraint portal_worker_kicks_pkey PRIMARY KEY (key)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица profiles
create table profiles (
  id uuid not null,
  studio_id uuid not null,
  full_name text,
  email text,
  phone text,
  created_at timestamp with time zone default now() not null,
  avatar_url text,
  constraint profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint profiles_pkey PRIMARY KEY (id),
  constraint profiles_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE RESTRICT
);
CREATE INDEX profiles_studio_id_idx ON public.profiles USING btree (studio_id);
CREATE INDEX profiles_studio_id_idx1 ON public.profiles USING btree (studio_id);
CREATE INDEX profiles_studio_id_idx2 ON public.profiles USING btree (studio_id);
-- RLS: включена
create policy "profiles self insert" on profiles for insert to authenticated
  with check (id = auth.uid());
create policy "profiles self or trainer select" on profiles for select to authenticated
  using (id = (( SELECT auth.uid() AS uid)) OR (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND (id <> ALL ((( SELECT auth_hidden_people_ids() AS auth_hidden_people_ids))::uuid[])));
create policy "profiles self or trainer update" on profiles for update to authenticated
  using (id = (( SELECT auth.uid() AS uid)) OR (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])));
CREATE TRIGGER profiles_avatar_purge_aud AFTER DELETE OR UPDATE OF avatar_url ON profiles FOR EACH ROW EXECUTE FUNCTION profiles_avatar_purge_aud();
CREATE TRIGGER profiles_guard_self_update BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION profiles_guard_self_update();
CREATE TRIGGER profiles_lock_identity_bu BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION profiles_lock_identity();
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица promo_codes
create table promo_codes (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  name text not null,
  code text not null,
  expires_at date,
  discount_type text not null,
  discount_value numeric(12,2) not null,
  usage_limit integer,
  usage_count integer default 0 not null,
  description text,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint promo_codes_discount_type_check CHECK (discount_type = ANY (ARRAY['amount'::text, 'percent'::text])),
  constraint promo_codes_discount_value_check CHECK (discount_value >= 0::numeric),
  constraint promo_codes_pkey PRIMARY KEY (id),
  constraint promo_codes_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX promo_codes_studio_code_idx ON public.promo_codes USING btree (studio_id, upper(code));
CREATE INDEX promo_codes_studio_idx ON public.promo_codes USING btree (studio_id, created_at DESC);
-- RLS: включена
create policy "promo_codes studio read" on promo_codes for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
create policy "promo_codes studio write" on promo_codes for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица push_deliveries
create table push_deliveries (
  id uuid default gen_random_uuid() not null,
  notification_id uuid not null,
  subscription_id uuid not null,
  user_id uuid not null,
  status text default 'pending'::text not null,
  attempts integer default 0 not null,
  claimed_at timestamp with time zone,
  sent_at timestamp with time zone,
  delivered_at timestamp with time zone,
  clicked_at timestamp with time zone,
  error text,
  created_at timestamp with time zone default now() not null,
  constraint push_deliveries_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES push_notifications(id) ON DELETE CASCADE,
  constraint push_deliveries_notification_id_subscription_id_key UNIQUE (notification_id, subscription_id),
  constraint push_deliveries_pkey PRIMARY KEY (id),
  constraint push_deliveries_status_check CHECK (status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text])),
  constraint push_deliveries_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES push_subscriptions(id) ON DELETE CASCADE
);
CREATE INDEX push_deliveries_queue_idx ON public.push_deliveries USING btree (created_at) WHERE (status = ANY (ARRAY['pending'::text, 'sending'::text]));
CREATE INDEX push_deliveries_subscription_idx ON public.push_deliveries USING btree (subscription_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица push_notifications
create table push_notifications (
  id uuid default gen_random_uuid() not null,
  studio_id uuid,
  title text not null,
  message text,
  action_url text,
  segments text[] default '{all}'::text[] not null,
  scheduled_at timestamp with time zone,
  sent_at timestamp with time zone,
  status text default 'draft'::text not null,
  sent_count integer default 0 not null,
  delivered_count integer default 0 not null,
  read_count integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  studio_ids uuid[] default '{}'::uuid[] not null,
  translations jsonb default '{}'::jsonb not null,
  recipients_count integer default 0 not null,
  devices_count integer default 0 not null,
  failed_count integer default 0 not null,
  finished_at timestamp with time zone,
  trigger_key text,
  constraint push_notifications_action_url_length CHECK (action_url IS NULL OR char_length(action_url) <= 1000) NOT VALID,
  constraint push_notifications_pkey PRIMARY KEY (id),
  constraint push_notifications_status_check CHECK (status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'sending'::text, 'sent'::text])),
  constraint push_notifications_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint push_notifications_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX push_notifications_due_idx ON public.push_notifications USING btree (scheduled_at) WHERE (status = 'scheduled'::text);
CREATE INDEX push_notifications_studio_created_idx ON public.push_notifications USING btree (studio_id, created_at DESC);
CREATE INDEX push_notifications_studio_ids_idx ON public.push_notifications USING gin (studio_ids);
CREATE INDEX push_notifications_trigger_idx ON public.push_notifications USING btree (trigger_key, created_at DESC) WHERE (trigger_key IS NOT NULL);
-- RLS: включена
create policy "push_notifications app delete" on push_notifications for delete to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "push_notifications app insert" on push_notifications for insert to authenticated
  with check (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "push_notifications app select" on push_notifications for select to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_any_studio(auth.uid(), studio_ids));
create policy "push_notifications app update" on push_notifications for update to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_any_studio(auth.uid(), studio_ids))
  with check (has_admin_section(auth.uid(), 'app'::text));
CREATE TRIGGER app_content_studios_guard BEFORE INSERT OR UPDATE OF studio_ids ON push_notifications FOR EACH ROW EXECUTE FUNCTION app_content_studios_guard();
CREATE TRIGGER push_notifications_guard BEFORE INSERT OR UPDATE ON push_notifications FOR EACH ROW EXECUTE FUNCTION push_notifications_guard();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица push_recipients
create table push_recipients (
  notification_id uuid not null,
  user_id uuid not null,
  created_at timestamp with time zone default now() not null,
  read_at timestamp with time zone,
  constraint push_recipients_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES push_notifications(id) ON DELETE CASCADE,
  constraint push_recipients_pkey PRIMARY KEY (notification_id, user_id),
  constraint push_recipients_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX push_recipients_user_idx ON public.push_recipients USING btree (user_id, created_at DESC);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица push_subscriptions
create table push_subscriptions (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  locale text default 'en'::text not null,
  app_format text,
  user_agent text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint push_subscriptions_app_format_check CHECK (app_format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint push_subscriptions_endpoint_key UNIQUE (endpoint),
  constraint push_subscriptions_locale_check CHECK (locale = ANY (ARRAY['en'::text, 'ka'::text, 'ru'::text])),
  constraint push_subscriptions_pkey PRIMARY KEY (id),
  constraint push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX push_subscriptions_user_idx ON public.push_subscriptions USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица push_trigger_log
create table push_trigger_log (
  trigger_key text not null,
  user_id uuid not null,
  ref text not null,
  notification_id uuid,
  created_at timestamp with time zone default now() not null,
  constraint push_trigger_log_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES push_notifications(id) ON DELETE SET NULL,
  constraint push_trigger_log_pkey PRIMARY KEY (trigger_key, user_id, ref),
  constraint push_trigger_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX push_trigger_log_created_idx ON public.push_trigger_log USING btree (created_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица push_triggers
create table push_triggers (
  format text not null,
  key text not null,
  enabled boolean default true not null,
  title text not null,
  message text,
  translations jsonb default '{}'::jsonb not null,
  action_url text,
  params jsonb default '{}'::jsonb not null,
  active_since timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint push_triggers_action_url_length CHECK (action_url IS NULL OR char_length(action_url) <= 1000) NOT VALID,
  constraint push_triggers_format_check CHECK (format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint push_triggers_pkey PRIMARY KEY (format, key),
  constraint push_triggers_title_check CHECK (btrim(title) <> ''::text)
);
-- RLS: включена
create policy "push_triggers app select" on push_triggers for select to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = push_triggers.format AND is_trainer(auth.uid(), s.id))));
create policy "push_triggers app update" on push_triggers for update to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND (EXISTS ( SELECT 1
   FROM studios s
  WHERE s.format = push_triggers.format AND is_trainer(auth.uid(), s.id))))
  with check (has_admin_section(auth.uid(), 'app'::text));
CREATE TRIGGER push_triggers_guard BEFORE UPDATE ON push_triggers FOR EACH ROW EXECUTE FUNCTION push_triggers_guard();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица push_vapid_keys
create table push_vapid_keys (
  id boolean default true not null,
  public_key text not null,
  private_jwk jsonb not null,
  created_at timestamp with time zone default now() not null,
  constraint push_vapid_keys_id_check CHECK (id),
  constraint push_vapid_keys_pkey PRIMARY KEY (id)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица refunds
create table refunds (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  sale_id uuid,
  other_sale_id uuid,
  amount numeric(12,2) not null,
  reason text,
  method payment_method,
  refunded_by uuid,
  refunded_by_name text,
  refunded_at timestamp with time zone default now() not null,
  created_at timestamp with time zone default now() not null,
  constraint refunds_amount_check CHECK (amount >= 0::numeric),
  constraint refunds_one_target CHECK (num_nonnulls(sale_id, other_sale_id) = 1),
  constraint refunds_other_sale_id_fkey FOREIGN KEY (other_sale_id) REFERENCES other_sales(id) ON DELETE CASCADE,
  constraint refunds_pkey PRIMARY KEY (id),
  constraint refunds_refunded_by_fkey FOREIGN KEY (refunded_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint refunds_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
  constraint refunds_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX refunds_other_sale_idx ON public.refunds USING btree (other_sale_id);
CREATE INDEX refunds_sale_idx ON public.refunds USING btree (sale_id);
CREATE INDEX refunds_studio_idx ON public.refunds USING btree (studio_id, refunded_at DESC);
-- RLS: включена
create policy "refunds studio rw" on refunds for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER refunds_packages_apply_ai AFTER INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION refunds_packages_apply();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица results
create table results (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  user_id uuid not null,
  session_id uuid,
  metric text not null,
  value numeric not null,
  unit text,
  recorded_at timestamp with time zone default now() not null,
  constraint results_pkey PRIMARY KEY (id),
  constraint results_session_id_fkey FOREIGN KEY (session_id) REFERENCES class_sessions(id) ON DELETE SET NULL,
  constraint results_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint results_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX results_studio_id_idx ON public.results USING btree (studio_id);
CREATE INDEX results_studio_id_idx1 ON public.results USING btree (studio_id);
CREATE INDEX results_studio_id_idx2 ON public.results USING btree (studio_id);
CREATE INDEX results_user_id_idx ON public.results USING btree (user_id);
CREATE INDEX results_user_id_idx1 ON public.results USING btree (user_id);
CREATE INDEX results_user_id_idx2 ON public.results USING btree (user_id);
-- RLS: включена
create policy "results self or trainer insert" on results for insert to authenticated
  with check (user_id = auth.uid() OR is_trainer(auth.uid(), studio_id));
create policy "results self or trainer select" on results for select to authenticated
  using (user_id = auth.uid() OR is_trainer(auth.uid(), studio_id));
create policy "results trainer delete" on results for delete to authenticated
  using (is_trainer(auth.uid(), studio_id));
create policy "results trainer update" on results for update to authenticated
  using (is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица sale_installments
create table sale_installments (
  id uuid default gen_random_uuid() not null,
  sale_id uuid not null,
  due_date date not null,
  amount numeric(12,2) not null,
  paid boolean default false not null,
  created_at timestamp with time zone default now() not null,
  paid_at date,
  payment_method payment_method,
  refunded boolean default false not null,
  constraint sale_installments_amount_check CHECK (amount >= 0::numeric),
  constraint sale_installments_pkey PRIMARY KEY (id),
  constraint sale_installments_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);
CREATE INDEX sale_installments_sale_idx ON public.sale_installments USING btree (sale_id);
-- RLS: включена
create policy "sale_installments client select own" on sale_installments for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM sales s
     JOIN clients c ON c.id = s.client_id
  WHERE s.id = sale_installments.sale_id AND c.user_id = auth.uid())));
create policy "sale_installments network read" on sale_installments for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM sales s
  WHERE s.id = sale_installments.sale_id AND (s.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
create policy "sale_installments network write" on sale_installments for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM sales s
  WHERE s.id = sale_installments.sale_id AND (s.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM sales s
  WHERE s.id = sale_installments.sale_id AND (s.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
create policy "sale_installments via sale" on sale_installments for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM sales s
  WHERE s.id = sale_installments.sale_id AND (s.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM sales s
  WHERE s.id = sale_installments.sale_id AND (s.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))));
CREATE TRIGGER trg_sale_installments_paid_at BEFORE INSERT OR UPDATE OF paid, paid_at ON sale_installments FOR EACH ROW EXECUTE FUNCTION sale_installments_paid_at();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица sale_items
create table sale_items (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  kind text not null,
  name text not null,
  price numeric(12,2) default 0 not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint sale_items_kind_check CHECK (kind = ANY (ARRAY['service'::text, 'product'::text])),
  constraint sale_items_pkey PRIMARY KEY (id),
  constraint sale_items_price_check CHECK (price >= 0::numeric),
  constraint sale_items_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX sale_items_studio_idx ON public.sale_items USING btree (studio_id, kind);
-- RLS: включена
create policy "sale_items staff write" on sale_items for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
create policy "sale_items studio read" on sale_items for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER sale_items_updated_at BEFORE UPDATE ON sale_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица sales
create table sales (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  client_id uuid not null,
  membership_id uuid not null,
  admin_id uuid,
  admin_name text,
  sold_at date default CURRENT_DATE not null,
  total_amount numeric(12,2) not null,
  down_payment_amount numeric(12,2) default 0 not null,
  remaining_installments smallint default 0 not null,
  comment text,
  created_at timestamp with time zone default now() not null,
  payment_type sale_payment_type default 'other'::sale_payment_type not null,
  promo_code text,
  payment_method payment_method,
  acquirer text,
  transaction_id text,
  acquirer_fee numeric(12,2) default 0 not null,
  fiscal_receipt_id text,
  list_price numeric(12,2),
  discount_amount numeric(12,2) default 0 not null,
  promo_code_id uuid,
  source text default 'admin'::text not null,
  sale_kind text,
  trainer_id uuid,
  trainer_name text,
  membership_note text,
  seller_id uuid,
  onec_ref text,
  transferred_from_client_id uuid,
  transferred_from_name text,
  transferred_at timestamp with time zone,
  transferred_by uuid,
  carryover_visits integer,
  carryover_personal integer,
  carryover_diagnostics integer,
  carryover_starts_on date,
  carryover_ends_on date,
  constraint sales_acquirer_fee_check CHECK (acquirer_fee >= 0::numeric),
  constraint sales_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint sales_carryover_terms_check CHECK (sale_kind IS DISTINCT FROM 'carryover'::text OR carryover_visits >= 0 AND carryover_personal >= 0 AND carryover_diagnostics >= 0 AND (carryover_visits + carryover_personal + carryover_diagnostics) > 0 AND carryover_starts_on IS NOT NULL AND carryover_ends_on IS NOT NULL AND carryover_ends_on >= carryover_starts_on),
  constraint sales_check CHECK (down_payment_amount >= 0::numeric AND down_payment_amount <= total_amount),
  constraint sales_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT,
  constraint sales_discount_amount_check CHECK (discount_amount >= 0::numeric),
  constraint sales_down_payment_check CHECK (down_payment_amount >= 0::numeric AND down_payment_amount <= total_amount),
  constraint sales_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES memberships(id) ON DELETE RESTRICT,
  constraint sales_pkey PRIMARY KEY (id),
  constraint sales_promo_code_id_fkey FOREIGN KEY (promo_code_id) REFERENCES promo_codes(id) ON DELETE SET NULL,
  constraint sales_remaining_installments_check CHECK (remaining_installments >= 0),
  constraint sales_sale_kind_check CHECK (sale_kind IS NULL OR (sale_kind = ANY (ARRAY['new'::text, 'trial'::text, 'upsell'::text, 'renewal'::text, 'carryover'::text]))),
  constraint sales_seller_id_fkey FOREIGN KEY (seller_id) REFERENCES trainers(id) ON DELETE SET NULL,
  constraint sales_source_check CHECK (source = ANY (ARRAY['admin'::text, 'mobile'::text])),
  constraint sales_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint sales_total_amount_check CHECK (total_amount >= 0::numeric),
  constraint sales_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE SET NULL,
  constraint sales_transferred_by_fkey FOREIGN KEY (transferred_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint sales_transferred_from_client_id_fkey FOREIGN KEY (transferred_from_client_id) REFERENCES clients(id) ON DELETE SET NULL
);
CREATE INDEX sales_client_idx ON public.sales USING btree (client_id);
CREATE INDEX sales_client_sold_idx ON public.sales USING btree (client_id, sold_at, created_at);
CREATE UNIQUE INDEX sales_onec_ref_key ON public.sales USING btree (onec_ref) WHERE (onec_ref IS NOT NULL);
CREATE INDEX sales_seller_idx ON public.sales USING btree (seller_id) WHERE (seller_id IS NOT NULL);
CREATE INDEX sales_sold_created_idx ON public.sales USING btree (sold_at DESC, created_at DESC, id);
CREATE INDEX sales_studio_sold_idx ON public.sales USING btree (studio_id, sold_at DESC);
CREATE INDEX sales_trainer_idx ON public.sales USING btree (trainer_id) WHERE (trainer_id IS NOT NULL);
-- RLS: включена
create policy "sales client insert own" on sales for insert to authenticated
  with check (admin_id IS NULL AND remaining_installments = 0 AND (EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = sales.client_id AND c.user_id = auth.uid() AND c.studio_id = sales.studio_id)));
create policy "sales client select own" on sales for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = sales.client_id AND c.user_id = auth.uid())));
create policy "sales network read" on sales for select to authenticated
  using (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]));
create policy "sales network update" on sales for update to authenticated
  using (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[]));
create policy "sales packages delete superadmin" on sales as restrictive for delete to authenticated
  using (NOT (EXISTS ( SELECT 1
   FROM studios st
  WHERE st.id = sales.studio_id AND st.format = 'packages'::text)) OR ('portal.admin'::text = ANY ((( SELECT auth_access_rights() AS auth_access_rights))::text[])) OR NOT ( SELECT access_is_managed(auth.uid()) AS access_is_managed) AND (studio_id = ANY ((( SELECT auth_owner_studio_ids() AS auth_owner_studio_ids))::uuid[])) OR admin_id = (( SELECT auth.uid() AS uid)) AND created_at > (now() - '00:15:00'::interval));
create policy "sales studio rw" on sales for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER sales_carryover_guard_biu BEFORE INSERT OR UPDATE OF membership_id, sale_kind ON sales FOR EACH ROW EXECUTE FUNCTION sales_carryover_guard();
CREATE TRIGGER sales_client_insert_guard_bi BEFORE INSERT ON sales FOR EACH ROW EXECUTE FUNCTION sales_client_insert_guard();
CREATE TRIGGER sales_comments_client_au AFTER UPDATE OF client_id ON sales FOR EACH ROW WHEN (old.client_id IS DISTINCT FROM new.client_id) EXECUTE FUNCTION client_comments_follow_sale();
CREATE TRIGGER sales_delete_client_memberships BEFORE DELETE ON sales FOR EACH ROW EXECUTE FUNCTION sales_delete_client_memberships();
CREATE TRIGGER sales_network_update_guard_bu BEFORE UPDATE ON sales FOR EACH ROW EXECUTE FUNCTION sales_network_update_guard();
CREATE TRIGGER sales_notes_to_comments_aiu AFTER INSERT OR UPDATE OF comment, membership_note ON sales FOR EACH ROW EXECUTE FUNCTION sales_notes_to_comments();
CREATE TRIGGER trg_activate_membership_from_sale AFTER INSERT ON sales FOR EACH ROW EXECUTE FUNCTION activate_membership_from_sale();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Вью sales_list
-- настройки: security_invoker=true
create view sales_list as
 SELECT s.id,
    s.studio_id,
    s.client_id,
    s.membership_id,
    s.admin_id,
    s.admin_name,
    s.sold_at,
    s.total_amount,
    s.down_payment_amount,
    s.remaining_installments,
    s.comment,
    s.created_at,
    s.payment_type,
    s.promo_code,
    s.payment_method,
    s.acquirer,
    s.transaction_id,
    s.acquirer_fee,
    s.fiscal_receipt_id,
    s.list_price,
    s.discount_amount,
    s.promo_code_id,
    s.source,
    s.sale_kind,
    s.trainer_id,
    s.trainer_name,
    s.membership_note,
    (((((COALESCE(cl.last_name, ''::text) || ' '::text) || COALESCE(cl.first_name, ''::text)) || ' '::text) || COALESCE(cl.full_name, ''::text)) || ' '::text) || COALESCE(m.name, ''::text) AS search_text,
        CASE
            WHEN cl.id IS NULL THEN NULL::json
            ELSE json_build_object('id', cl.id, 'full_name', cl.full_name, 'first_name', cl.first_name, 'last_name', cl.last_name, 'phone', cl.phone, 'email', cl.email)
        END AS clients,
        CASE
            WHEN m.id IS NULL THEN NULL::json
            ELSE json_build_object('id', m.id, 'name', m.name)
        END AS memberships,
    COALESCE(( SELECT json_agg(json_build_object('id', cm.id, 'status', cm.status, 'auto_renew', cm.auto_renew, 'ends_at', cm.ends_at, 'cancelled_at', cm.cancelled_at)) AS json_agg
           FROM client_memberships cm
          WHERE cm.sale_id = s.id), '[]'::json) AS client_memberships
   FROM sales s
     LEFT JOIN clients cl ON cl.id = s.client_id
     LEFT JOIN memberships m ON m.id = s.membership_id;
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица schedule_bookings
create table schedule_bookings (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  entry_id uuid not null,
  user_id uuid,
  status booking_status default 'booked'::booking_status not null,
  created_at timestamp with time zone default now() not null,
  cancelled_at timestamp with time zone,
  client_id uuid,
  charged_membership_id uuid,
  charged_balance text,
  no_show_excused boolean,
  no_show_comment text,
  booked_by uuid,
  booked_at timestamp with time zone,
  cancel_reason text,
  cancelled_lead_minutes integer,
  cancelled_by uuid,
  cancelled_by_kind text,
  constraint schedule_bookings_cancelled_by_kind_check CHECK (cancelled_by_kind IS NULL OR (cancelled_by_kind = ANY (ARRAY['client'::text, 'admin'::text]))),
  constraint schedule_bookings_charged_balance_check CHECK (charged_balance IS NULL OR (charged_balance = ANY (ARRAY['visits'::text, 'personal'::text, 'diagnostic'::text]))),
  constraint schedule_bookings_charged_membership_id_fkey FOREIGN KEY (charged_membership_id) REFERENCES client_memberships(id) ON DELETE SET NULL,
  constraint schedule_bookings_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint schedule_bookings_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES schedule_entries(id) ON DELETE CASCADE,
  constraint schedule_bookings_entry_id_user_id_key UNIQUE (entry_id, user_id),
  constraint schedule_bookings_person_chk CHECK (user_id IS NOT NULL OR client_id IS NOT NULL),
  constraint schedule_bookings_pkey PRIMARY KEY (id),
  constraint schedule_bookings_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint schedule_bookings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX schedule_bookings_charged_idx ON public.schedule_bookings USING btree (charged_membership_id) WHERE (charged_membership_id IS NOT NULL);
CREATE INDEX schedule_bookings_client_idx ON public.schedule_bookings USING btree (client_id);
CREATE UNIQUE INDEX schedule_bookings_entry_client_uniq ON public.schedule_bookings USING btree (entry_id, client_id) WHERE (client_id IS NOT NULL);
CREATE INDEX schedule_bookings_entry_idx ON public.schedule_bookings USING btree (entry_id);
CREATE INDEX schedule_bookings_entry_status_idx ON public.schedule_bookings USING btree (entry_id, status);
CREATE INDEX schedule_bookings_studio_idx ON public.schedule_bookings USING btree (studio_id);
CREATE INDEX schedule_bookings_user_idx ON public.schedule_bookings USING btree (user_id);
-- RLS: включена
create policy "schedule_bookings self or trainer select" on schedule_bookings for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])));
create policy "schedule_bookings trainer write" on schedule_bookings for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER schedule_bookings_booked_by_biu BEFORE INSERT OR UPDATE OF status ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_booked_by();
CREATE TRIGGER schedule_bookings_cancelled_by_biu BEFORE INSERT OR UPDATE ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_cancelled_by_biu();
CREATE TRIGGER schedule_bookings_entry_not_cancelled_biu BEFORE INSERT OR UPDATE OF status ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_entry_not_cancelled();
CREATE TRIGGER schedule_bookings_group_only_bi BEFORE INSERT ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_group_only();
CREATE TRIGGER schedule_bookings_last_visit_client AFTER UPDATE ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION update_last_visit_by_client();
CREATE TRIGGER schedule_bookings_link_person_biu BEFORE INSERT OR UPDATE OF user_id, client_id ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_link_person();
CREATE TRIGGER schedule_bookings_log_aiu AFTER INSERT OR UPDATE ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION bookings_log_sync();
CREATE TRIGGER schedule_bookings_log_client_aiu AFTER INSERT OR UPDATE ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION bookings_log_fill_client();
CREATE TRIGGER schedule_bookings_log_kcal_aiu AFTER INSERT OR UPDATE OF status ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_fill_calories();
CREATE TRIGGER schedule_bookings_no_late_self_cancel_bu BEFORE UPDATE OF status ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_no_late_self_cancel();
CREATE TRIGGER schedule_bookings_refund_ad AFTER DELETE ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_refund_on_delete();
CREATE TRIGGER schedule_bookings_same_studio_biu BEFORE INSERT OR UPDATE OF studio_id, entry_id, client_id ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_same_studio();
CREATE TRIGGER schedule_bookings_status_charge_biu BEFORE INSERT OR UPDATE OF status ON schedule_bookings FOR EACH ROW EXECUTE FUNCTION schedule_bookings_charge_balance();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица schedule_days
create table schedule_days (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  day date not null,
  type text not null,
  created_at timestamp with time zone default now() not null,
  constraint schedule_days_pkey PRIMARY KEY (id),
  constraint schedule_days_studio_id_day_key UNIQUE (studio_id, day),
  constraint schedule_days_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint schedule_days_type_check CHECK (type = ANY (ARRAY['strength'::text, 'cardio'::text, 'hybrid'::text, 'recovery'::text]))
);
CREATE INDEX schedule_days_day_idx ON public.schedule_days USING btree (day);
CREATE INDEX schedule_days_studio_idx ON public.schedule_days USING btree (studio_id);
-- RLS: включена
create policy "schedule_days studio select" on schedule_days for select to authenticated
  using (studio_id = current_studio_id(auth.uid()));
create policy "schedule_days trainer write" on schedule_days for all to authenticated
  using (is_trainer(auth.uid(), studio_id))
  with check (is_trainer(auth.uid(), studio_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица schedule_entries
create table schedule_entries (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  workout_id uuid,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  created_at timestamp with time zone default now() not null,
  waitlist_count integer default 0 not null,
  capacity integer,
  booked_count integer default 0 not null,
  kind text default 'group'::text not null,
  title text,
  pay_rate numeric(10,2),
  cancelled_at timestamp with time zone,
  cancel_reason text,
  cancelled_by uuid,
  constraint schedule_entries_booked_le_capacity CHECK (capacity IS NULL OR booked_count <= capacity),
  constraint schedule_entries_kind_check CHECK (kind = ANY (ARRAY['group'::text, 'personal'::text, 'diagnostic'::text, 'other'::text])),
  constraint schedule_entries_kind_fields CHECK (kind = 'group'::text AND workout_id IS NOT NULL OR (kind = ANY (ARRAY['personal'::text, 'diagnostic'::text])) AND workout_id IS NULL OR kind = 'other'::text AND workout_id IS NULL AND NULLIF(btrim(title), ''::text) IS NOT NULL),
  constraint schedule_entries_pay_rate_check CHECK (pay_rate IS NULL OR pay_rate >= 0::numeric),
  constraint schedule_entries_pkey PRIMARY KEY (id),
  constraint schedule_entries_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint schedule_entries_waitlist_count_check CHECK (waitlist_count >= 0),
  constraint schedule_entries_waitlist_spot_push_au TRIGGER DEFERRABLE INITIALLY DEFERRED,
  constraint schedule_entries_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);
CREATE INDEX schedule_entries_starts_idx ON public.schedule_entries USING btree (starts_at);
CREATE INDEX schedule_entries_studio_idx ON public.schedule_entries USING btree (studio_id);
CREATE INDEX schedule_entries_studio_starts_idx ON public.schedule_entries USING btree (studio_id, starts_at);
-- RLS: включена
create policy "schedule client browse" on schedule_entries for select to authenticated
  using (kind = 'group'::text AND cancelled_at IS NULL AND (studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[])));
create policy "schedule own diagnostic" on schedule_entries for select to authenticated
  using (kind = 'diagnostic'::text AND cancelled_at IS NULL AND client_has_entry_booking(id));
create policy "schedule studio select" on schedule_entries for select to authenticated
  using (studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)) AND (kind = 'group'::text AND cancelled_at IS NULL OR (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))));
create policy "schedule trainer write" on schedule_entries for all to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER schedule_entries_cancel_log_ad AFTER DELETE ON schedule_entries FOR EACH ROW EXECUTE FUNCTION bookings_log_cancel_on_entry_delete();
CREATE TRIGGER schedule_entries_fill_capacity_bi BEFORE INSERT ON schedule_entries FOR EACH ROW EXECUTE FUNCTION schedule_entries_fill_capacity();
CREATE TRIGGER schedule_entries_trainer_cancel_push_au AFTER UPDATE OF cancelled_at ON schedule_entries FOR EACH ROW EXECUTE FUNCTION schedule_entries_trainer_cancel_push();
CREATE CONSTRAINT TRIGGER schedule_entries_waitlist_spot_push_au AFTER UPDATE OF booked_count, capacity ON schedule_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (new.booked_count < old.booked_count OR new.capacity IS DISTINCT FROM old.capacity) EXECUTE FUNCTION schedule_entries_waitlist_spot_push();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица schedule_entry_substitutions
create table schedule_entry_substitutions (
  entry_id uuid not null,
  trainer_id uuid not null,
  replaced_trainer_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint schedule_entry_substitutions_entry_id_trainer_id_fkey FOREIGN KEY (entry_id, trainer_id) REFERENCES schedule_entry_trainers(entry_id, trainer_id) ON DELETE CASCADE,
  constraint schedule_entry_substitutions_not_self CHECK (replaced_trainer_id <> trainer_id),
  constraint schedule_entry_substitutions_pkey PRIMARY KEY (entry_id, trainer_id),
  constraint schedule_entry_substitutions_replaced_trainer_id_fkey FOREIGN KEY (replaced_trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "subs client browse" on schedule_entry_substitutions for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_substitutions.entry_id AND e.kind = 'group'::text AND e.cancelled_at IS NULL AND (e.studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[])))));
create policy "subs studio select" on schedule_entry_substitutions for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_substitutions.entry_id AND e.studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)) AND (e.kind = 'group'::text AND e.cancelled_at IS NULL OR (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))))));
create policy "subs trainer write" on schedule_entry_substitutions for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_substitutions.entry_id AND (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_substitutions.entry_id AND (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))));
CREATE TRIGGER schedule_entry_substitutions_trainer_push_ai AFTER INSERT ON schedule_entry_substitutions FOR EACH ROW EXECUTE FUNCTION schedule_entry_substitutions_trainer_push();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица schedule_entry_trainers
create table schedule_entry_trainers (
  entry_id uuid not null,
  trainer_id uuid not null,
  constraint schedule_entry_trainers_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES schedule_entries(id) ON DELETE CASCADE,
  constraint schedule_entry_trainers_pkey PRIMARY KEY (entry_id, trainer_id),
  constraint schedule_entry_trainers_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX schedule_entry_trainers_entry_idx ON public.schedule_entry_trainers USING btree (entry_id);
CREATE INDEX schedule_entry_trainers_trainer_idx ON public.schedule_entry_trainers USING btree (trainer_id);
-- RLS: включена
create policy "set client browse" on schedule_entry_trainers for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_trainers.entry_id AND e.kind = 'group'::text AND e.cancelled_at IS NULL AND (e.studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[])))));
create policy "set own diagnostic" on schedule_entry_trainers for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_trainers.entry_id AND e.kind = 'diagnostic'::text AND e.cancelled_at IS NULL AND client_has_entry_booking(e.id))));
create policy "set studio select" on schedule_entry_trainers for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_trainers.entry_id AND e.studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)) AND (e.kind = 'group'::text AND e.cancelled_at IS NULL OR (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]))))));
create policy "set trainer write" on schedule_entry_trainers for all to authenticated
  using ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_trainers.entry_id AND (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))))
  with check ((EXISTS ( SELECT 1
   FROM schedule_entries e
  WHERE e.id = schedule_entry_trainers.entry_id AND (e.studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])))));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица scripts_call_runs
create table scripts_call_runs (
  id uuid not null,
  section_id uuid not null,
  section_title text default ''::text not null,
  user_id uuid default auth.uid() not null,
  user_name text default ''::text not null,
  studio text default ''::text not null,
  lang text default 'ru'::text not null,
  flow_version timestamp with time zone,
  path jsonb default '[]'::jsonb not null,
  steps integer default 0 not null,
  last_node_id text default ''::text not null,
  last_node_title text default ''::text not null,
  started_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  ended_at timestamp with time zone,
  constraint scripts_call_runs_path_check CHECK (jsonb_typeof(path) = 'array'::text),
  constraint scripts_call_runs_pkey PRIMARY KEY (id),
  constraint scripts_call_runs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX scripts_call_runs_section_time_idx ON public.scripts_call_runs USING btree (section_id, started_at);
CREATE INDEX scripts_call_runs_time_idx ON public.scripts_call_runs USING btree (started_at);
CREATE INDEX scripts_call_runs_user_time_idx ON public.scripts_call_runs USING btree (user_id, started_at);
-- RLS: включена
create policy "scripts_call_runs insert" on scripts_call_runs for insert to authenticated
  with check (user_id = auth.uid() AND scripts_can_read(auth.uid()));
create policy "scripts_call_runs read" on scripts_call_runs for select to authenticated
  using (user_id = auth.uid() OR scripts_can_edit(auth.uid()));
create policy "scripts_call_runs update own" on scripts_call_runs for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица scripts_changes
create table scripts_changes (
  id uuid default gen_random_uuid() not null,
  item_id uuid,
  item_title text default ''::text not null,
  action text not null,
  before jsonb,
  after jsonb,
  change_note text default ''::text not null,
  author text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  constraint scripts_changes_action_check CHECK (action = ANY (ARRAY['created'::text, 'updated'::text, 'deleted'::text])),
  constraint scripts_changes_pkey PRIMARY KEY (id)
);
CREATE INDEX scripts_changes_time_idx ON public.scripts_changes USING btree (created_at DESC, id DESC);
-- RLS: включена
create policy "scripts_changes read" on scripts_changes for select to authenticated
  using (scripts_can_read(auth.uid()));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица scripts_copies
create table scripts_copies (
  id uuid default gen_random_uuid() not null,
  item_id uuid,
  item_title text default ''::text not null,
  user_id uuid default auth.uid() not null,
  user_name text default ''::text not null,
  lang text not null,
  studio text default ''::text not null,
  source text default 'card'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint scripts_copies_lang_check CHECK (lang = ANY (ARRAY['ru'::text, 'en'::text, 'ka'::text])),
  constraint scripts_copies_pkey PRIMARY KEY (id),
  constraint scripts_copies_source_check CHECK (source = 'card'::text),
  constraint scripts_copies_studio_check CHECK (length(studio) <= 120),
  constraint scripts_copies_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX scripts_copies_time_idx ON public.scripts_copies USING btree (created_at);
CREATE INDEX scripts_copies_user_time_idx ON public.scripts_copies USING btree (user_id, created_at);
-- RLS: включена
create policy "scripts_copies insert" on scripts_copies for insert to authenticated
  with check (scripts_can_read(auth.uid()));
create policy "scripts_copies read" on scripts_copies for select to authenticated
  using (scripts_can_read(auth.uid()));
CREATE TRIGGER scripts_copies_before BEFORE INSERT ON scripts_copies FOR EACH ROW EXECUTE FUNCTION scripts_copies_before();
-- права anon: нет
-- права authenticated: insert, select

-- ======================================================================
-- Таблица scripts_items
create table scripts_items (
  id uuid default gen_random_uuid() not null,
  section_id uuid not null,
  title text not null,
  kind text default 'chat'::text not null,
  keywords text default ''::text not null,
  note text default ''::text not null,
  follow_up text default ''::text not null,
  variants jsonb default '[]'::jsonb not null,
  position integer default 0 not null,
  updated_at timestamp with time zone default now() not null,
  updated_by text default ''::text not null,
  change_note text default ''::text not null,
  constraint scripts_items_kind_check CHECK (kind = ANY (ARRAY['chat'::text, 'call'::text, 'task'::text, 'info'::text])),
  constraint scripts_items_pkey PRIMARY KEY (id),
  constraint scripts_items_section_id_fkey FOREIGN KEY (section_id) REFERENCES scripts_sections(id) ON DELETE RESTRICT,
  constraint scripts_items_title_check CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 255),
  constraint scripts_items_variants_check CHECK (jsonb_typeof(variants) = 'array'::text)
);
CREATE INDEX scripts_items_section_idx ON public.scripts_items USING btree (section_id, "position");
-- RLS: включена
create policy "scripts_items edit" on scripts_items for all to authenticated
  using (scripts_can_edit(auth.uid()))
  with check (scripts_can_edit(auth.uid()));
create policy "scripts_items read" on scripts_items for select to authenticated
  using (scripts_can_read(auth.uid()));
CREATE TRIGGER scripts_items_after AFTER INSERT OR DELETE OR UPDATE ON scripts_items FOR EACH ROW EXECUTE FUNCTION scripts_items_after();
CREATE TRIGGER scripts_items_before BEFORE INSERT OR UPDATE ON scripts_items FOR EACH ROW EXECUTE FUNCTION scripts_items_before();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица scripts_sections
create table scripts_sections (
  id uuid default gen_random_uuid() not null,
  title text not null,
  icon text default ''::text not null,
  position integer default 0 not null,
  kind text default 'text'::text not null,
  flow jsonb,
  flow_updated_at timestamp with time zone,
  flow_updated_by text default ''::text not null,
  flow_change_note text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  constraint scripts_sections_flow_kind CHECK ((kind = 'call'::text) = (flow IS NOT NULL) AND (flow IS NULL OR jsonb_typeof(flow -> 'nodes'::text) = 'array'::text)),
  constraint scripts_sections_icon_check CHECK (icon ~ '^[a-z0-9-]{0,40}$'::text),
  constraint scripts_sections_kind_check CHECK (kind = ANY (ARRAY['text'::text, 'call'::text])),
  constraint scripts_sections_pkey PRIMARY KEY (id),
  constraint scripts_sections_title_check CHECK (length(btrim(title)) >= 1 AND length(btrim(title)) <= 255)
);
CREATE INDEX scripts_sections_position_idx ON public.scripts_sections USING btree ("position");
-- RLS: включена
create policy "scripts_sections edit" on scripts_sections for all to authenticated
  using (scripts_can_edit(auth.uid()))
  with check (scripts_can_edit(auth.uid()));
create policy "scripts_sections read" on scripts_sections for select to authenticated
  using (scripts_can_read(auth.uid()));
CREATE TRIGGER scripts_sections_after AFTER UPDATE ON scripts_sections FOR EACH ROW EXECUTE FUNCTION scripts_sections_after();
CREATE TRIGGER scripts_sections_before BEFORE INSERT OR DELETE OR UPDATE ON scripts_sections FOR EACH ROW EXECUTE FUNCTION scripts_sections_before();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица scripts_seen
create table scripts_seen (
  user_id uuid default auth.uid() not null,
  suggestions_seen_at timestamp with time zone default now() not null,
  constraint scripts_seen_pkey PRIMARY KEY (user_id),
  constraint scripts_seen_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "scripts_seen own" on scripts_seen for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() AND scripts_can_read(auth.uid()));
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица scripts_settings
create table scripts_settings (
  id boolean default true not null,
  data jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone,
  updated_by text default ''::text not null,
  constraint scripts_settings_data_check CHECK (jsonb_typeof(data) = 'object'::text),
  constraint scripts_settings_id_check CHECK (id),
  constraint scripts_settings_pkey PRIMARY KEY (id)
);
-- RLS: включена
create policy "scripts_settings edit" on scripts_settings for all to authenticated
  using (scripts_can_edit(auth.uid()))
  with check (scripts_can_edit(auth.uid()));
create policy "scripts_settings read" on scripts_settings for select to authenticated
  using (scripts_can_read(auth.uid()));
CREATE TRIGGER scripts_settings_before BEFORE INSERT OR UPDATE ON scripts_settings FOR EACH ROW EXECUTE FUNCTION scripts_settings_before();
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица scripts_suggestions
create table scripts_suggestions (
  id uuid default gen_random_uuid() not null,
  author_id uuid default auth.uid() not null,
  author_name text default ''::text not null,
  item_id uuid,
  item_title text default ''::text not null,
  text text not null,
  status text default 'open'::text not null,
  created_at timestamp with time zone default now() not null,
  resolved_at timestamp with time zone,
  resolved_by text default ''::text not null,
  constraint scripts_suggestions_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint scripts_suggestions_pkey PRIMARY KEY (id),
  constraint scripts_suggestions_status_check CHECK (status = ANY (ARRAY['open'::text, 'done'::text])),
  constraint scripts_suggestions_text_check CHECK (length(btrim(text)) >= 3 AND length(btrim(text)) <= 3000)
);
CREATE INDEX scripts_suggestions_time_idx ON public.scripts_suggestions USING btree (created_at DESC, id DESC);
-- RLS: включена
create policy "scripts_suggestions insert" on scripts_suggestions for insert to authenticated
  with check (scripts_can_read(auth.uid()));
create policy "scripts_suggestions read" on scripts_suggestions for select to authenticated
  using (scripts_can_read(auth.uid()));
create policy "scripts_suggestions resolve" on scripts_suggestions for update to authenticated
  using (scripts_can_edit(auth.uid()))
  with check (scripts_can_edit(auth.uid()));
CREATE TRIGGER scripts_suggestions_before BEFORE INSERT OR UPDATE ON scripts_suggestions FOR EACH ROW EXECUTE FUNCTION scripts_suggestions_before();
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица services
create table services (
  id uuid default gen_random_uuid() not null,
  studio_id uuid,
  position integer default 0 not null,
  image_url text,
  banner_url text,
  title text not null,
  description text,
  full_title text,
  full_text text,
  button_text text,
  button_url text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  studio_ids uuid[] default '{}'::uuid[] not null,
  translations jsonb default '{}'::jsonb not null,
  constraint services_pkey PRIMARY KEY (id),
  constraint services_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint services_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX services_studio_ids_idx ON public.services USING gin (studio_ids);
CREATE INDEX services_studio_position_idx ON public.services USING btree (studio_id, "position");
-- RLS: включена
create policy "services app delete" on services for delete to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "services app insert" on services for insert to authenticated
  with check (has_admin_section(auth.uid(), 'app'::text) AND staff_has_all_studios(auth.uid(), studio_ids));
create policy "services app update" on services for update to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND staff_has_any_studio(auth.uid(), studio_ids))
  with check (has_admin_section(auth.uid(), 'app'::text));
create policy "services public read" on services for select to anon, authenticated
  using (true);
CREATE TRIGGER app_content_studios_guard BEFORE INSERT OR UPDATE OF studio_ids ON services FOR EACH ROW EXECUTE FUNCTION app_content_studios_guard();
CREATE TRIGGER services_files_purge_aud AFTER DELETE OR UPDATE OF image_url, banner_url ON services FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('services-media', 'image_url', 'banner_url');
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица storage_purge_queue
create table storage_purge_queue (
  bucket_id text not null,
  name text not null,
  queued_at timestamp with time zone default now() not null,
  constraint storage_purge_queue_pkey PRIMARY KEY (bucket_id, name)
);
CREATE INDEX storage_purge_queue_at_idx ON public.storage_purge_queue USING btree (queued_at);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица studio_app_settings
create table studio_app_settings (
  studio_id uuid not null,
  write_url text,
  call_url text,
  feedback_url text,
  cancel_booking_minutes integer default 180 not null,
  updated_at timestamp with time zone default now() not null,
  about text,
  photo_path text,
  google_maps_url text,
  yandex_maps_url text,
  instagram_url text,
  whatsapp_url text,
  messenger_url text,
  translations jsonb default '{}'::jsonb not null,
  constraint studio_app_settings_cancel_booking_minutes_check CHECK (cancel_booking_minutes >= 0),
  constraint studio_app_settings_pkey PRIMARY KEY (studio_id),
  constraint studio_app_settings_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint studio_app_settings_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
-- RLS: включена
create policy "studio_app_settings read" on studio_app_settings for select to anon, authenticated
  using (true);
create policy "studio_app_settings write" on studio_app_settings for all to authenticated
  using (has_admin_section(auth.uid(), 'app'::text) AND is_trainer(auth.uid(), studio_id))
  with check (has_admin_section(auth.uid(), 'app'::text) AND is_trainer(auth.uid(), studio_id));
CREATE TRIGGER studio_app_settings_files_purge_aud AFTER DELETE OR UPDATE OF photo_path ON studio_app_settings FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('studio-photos', 'photo_path');
-- права anon: select
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица studio_owners
create table studio_owners (
  studio_id uuid not null,
  user_id uuid not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid,
  constraint studio_owners_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint studio_owners_pkey PRIMARY KEY (studio_id, user_id),
  constraint studio_owners_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint studio_owners_user_id_fkey FOREIGN KEY (user_id) REFERENCES portal_users(user_id) ON DELETE CASCADE
);
CREATE INDEX studio_owners_user_idx ON public.studio_owners USING btree (user_id);
-- RLS: включена
create policy "studio_owners read" on studio_owners for select to authenticated
  using (( SELECT is_portal_user(auth.uid()) AS is_portal_user));
CREATE TRIGGER studio_owners_access_mark_aiud AFTER INSERT OR DELETE ON studio_owners FOR EACH ROW EXECUTE FUNCTION studio_owners_access_mark();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица studio_pay_scheme_workouts
create table studio_pay_scheme_workouts (
  studio_id uuid not null,
  workout_id uuid not null,
  scheme_id uuid not null,
  constraint studio_pay_scheme_workouts_pkey PRIMARY KEY (studio_id, workout_id),
  constraint studio_pay_scheme_workouts_scheme_id_fkey FOREIGN KEY (scheme_id) REFERENCES studio_pay_schemes(id) ON DELETE CASCADE,
  constraint studio_pay_scheme_workouts_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint studio_pay_scheme_workouts_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);
CREATE INDEX studio_pay_scheme_workouts_scheme_idx ON public.studio_pay_scheme_workouts USING btree (scheme_id);
-- RLS: включена
create policy "studio_pay_scheme_workouts staff" on studio_pay_scheme_workouts for all to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section))
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
CREATE TRIGGER studio_pay_scheme_workouts_biu BEFORE INSERT OR UPDATE ON studio_pay_scheme_workouts FOR EACH ROW EXECUTE FUNCTION studio_pay_scheme_workouts_bi();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица studio_pay_schemes
create table studio_pay_schemes (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  name text not null,
  is_default boolean default false not null,
  min_amount numeric(10,2) default 0 not null,
  min_up_to integer default 0 not null,
  per_person numeric(10,2) default 0 not null,
  bonuses jsonb default '[]'::jsonb not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint studio_pay_schemes_pkey PRIMARY KEY (id),
  constraint studio_pay_schemes_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint studio_pay_schemes_values_check CHECK (length(btrim(name)) >= 1 AND length(btrim(name)) <= 60 AND min_amount >= 0::numeric AND per_person >= 0::numeric AND min_up_to >= 0 AND min_up_to <= 100 AND jsonb_typeof(bonuses) = 'array'::text)
);
CREATE UNIQUE INDEX studio_pay_schemes_one_default ON public.studio_pay_schemes USING btree (studio_id) WHERE is_default;
CREATE INDEX studio_pay_schemes_studio_idx ON public.studio_pay_schemes USING btree (studio_id);
-- RLS: включена
create policy "studio_pay_schemes staff" on studio_pay_schemes for all to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section))
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица studio_pay_settings
create table studio_pay_settings (
  studio_id uuid not null,
  per_person boolean default false not null,
  trial_sale_bonus numeric(10,2),
  updated_at timestamp with time zone default now() not null,
  constraint studio_pay_settings_bonus_check CHECK (trial_sale_bonus IS NULL OR trial_sale_bonus >= 0::numeric),
  constraint studio_pay_settings_pkey PRIMARY KEY (studio_id),
  constraint studio_pay_settings_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "studio_pay_settings staff" on studio_pay_settings for all to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section))
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица studios
create table studios (
  id uuid default gen_random_uuid() not null,
  name text not null,
  slug text default ('studio-'::text || substr(md5((gen_random_uuid())::text), 1, 8)) not null,
  created_at timestamp with time zone default now() not null,
  format text default 'subscription'::text not null,
  brand_color text default '#f763fc'::text not null,
  logo_url text,
  address text,
  translations jsonb default '{}'::jsonb not null,
  photo_url text,
  brand_id uuid,
  ownership text default 'own'::text not null,
  city text,
  google_maps_url text,
  yandex_maps_url text,
  booking_closed boolean default false not null,
  timezone text default 'Europe/Moscow'::text not null,
  constraint studios_brand_color_check CHECK (brand_color ~ '^#[0-9a-fA-F]{6}$'::text),
  constraint studios_brand_id_fkey FOREIGN KEY (brand_id) REFERENCES org_brands(id) ON DELETE SET NULL,
  constraint studios_city_check CHECK (city IS NULL OR char_length(city) <= 80),
  constraint studios_format_check CHECK (format = ANY (ARRAY['subscription'::text, 'packages'::text])),
  constraint studios_map_urls_check CHECK ((google_maps_url IS NULL OR google_maps_url ~ '^https://\S+$'::text) AND (yandex_maps_url IS NULL OR yandex_maps_url ~ '^https://\S+$'::text)),
  constraint studios_ownership_check CHECK (ownership = ANY (ARRAY['own'::text, 'franchise'::text])),
  constraint studios_pkey PRIMARY KEY (id),
  constraint studios_slug_key UNIQUE (slug),
  constraint studios_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX studios_brand_idx ON public.studios USING btree (brand_id);
-- RLS: включена
create policy "studios public read" on studios for select to anon, authenticated
  using (true);
create policy "studios updatable by owners" on studios for update to authenticated
  using (has_role(auth.uid(), id, 'owner'::app_role))
  with check (has_role(auth.uid(), id, 'owner'::app_role));
CREATE TRIGGER studios_access_mark_aiud AFTER INSERT OR DELETE OR UPDATE ON studios FOR EACH ROW EXECUTE FUNCTION studios_access_mark();
CREATE TRIGGER studios_app_content_cleanup AFTER DELETE ON studios FOR EACH ROW EXECUTE FUNCTION studios_app_content_cleanup();
CREATE TRIGGER studios_files_purge_aud AFTER DELETE OR UPDATE OF logo_url, photo_url ON studios FOR EACH ROW EXECUTE FUNCTION studios_files_purge_aud();
CREATE TRIGGER studios_packages_catalog_rehome_bd BEFORE DELETE ON studios FOR EACH ROW EXECUTE FUNCTION studios_packages_catalog_rehome();
CREATE TRIGGER studios_timezone_check_biu BEFORE INSERT OR UPDATE OF timezone ON studios FOR EACH ROW EXECUTE FUNCTION studios_timezone_check();
-- права anon: select (id, name, slug, created_at, format, brand_color, logo_url, address, translations, photo_url, brand_id, ownership, city, google_maps_url, yandex_maps_url, booking_closed, timezone)
-- права authenticated: select (id, name, slug, created_at, format, brand_color, logo_url, address, translations, photo_url, brand_id, ownership, city, google_maps_url, yandex_maps_url, booking_closed, timezone)

-- ======================================================================
-- Таблица task_checklist_items
create table task_checklist_items (
  id uuid default gen_random_uuid() not null,
  checklist_id uuid not null,
  task_id uuid not null,
  text text not null,
  sort_order integer default 0 not null,
  assignee_id uuid,
  done_at timestamp with time zone,
  done_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint task_checklist_items_assignee_id_fkey FOREIGN KEY (assignee_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_checklist_items_checklist_id_fkey FOREIGN KEY (checklist_id) REFERENCES task_checklists(id) ON DELETE CASCADE,
  constraint task_checklist_items_done_by_fkey FOREIGN KEY (done_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_checklist_items_pkey PRIMARY KEY (id),
  constraint task_checklist_items_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_checklist_items_text_check CHECK (char_length(btrim(text)) >= 1 AND char_length(btrim(text)) <= 1000)
);
CREATE INDEX task_checklist_items_assignee_idx ON public.task_checklist_items USING btree (assignee_id) WHERE (done_at IS NULL);
CREATE INDEX task_checklist_items_list_idx ON public.task_checklist_items USING btree (checklist_id, sort_order);
CREATE INDEX task_checklist_items_task_idx ON public.task_checklist_items USING btree (task_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_checklists
create table task_checklists (
  id uuid default gen_random_uuid() not null,
  task_id uuid not null,
  title text not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint task_checklists_pkey PRIMARY KEY (id),
  constraint task_checklists_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_checklists_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)
);
CREATE INDEX task_checklists_task_idx ON public.task_checklists USING btree (task_id, sort_order);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_comments
create table task_comments (
  id uuid default gen_random_uuid() not null,
  task_id uuid not null,
  author_id uuid,
  reply_to uuid,
  body text default ''::text not null,
  attachments jsonb default '[]'::jsonb not null,
  client_id uuid,
  search tsvector generated always as (to_tsvector('russian'::regconfig, body)) stored,
  created_at timestamp with time zone default clock_timestamp() not null,
  edited_at timestamp with time zone,
  deleted_at timestamp with time zone,
  constraint task_comments_attachments_check CHECK (jsonb_typeof(attachments) = 'array'::text),
  constraint task_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_comments_body_check CHECK (char_length(body) <= 10000),
  constraint task_comments_pkey PRIMARY KEY (id),
  constraint task_comments_reply_to_fkey FOREIGN KEY (reply_to) REFERENCES task_comments(id) ON DELETE SET NULL,
  constraint task_comments_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX task_comments_attachments_idx ON public.task_comments USING gin (attachments jsonb_path_ops);
CREATE UNIQUE INDEX task_comments_client_uidx ON public.task_comments USING btree (author_id, client_id) WHERE (client_id IS NOT NULL);
CREATE INDEX task_comments_reply_idx ON public.task_comments USING btree (reply_to) WHERE (reply_to IS NOT NULL);
CREATE INDEX task_comments_search_idx ON public.task_comments USING gin (search);
CREATE INDEX task_comments_task_idx ON public.task_comments USING btree (task_id, created_at);
-- RLS: включена
CREATE TRIGGER task_comments_deleted_au AFTER UPDATE OF deleted_at ON task_comments FOR EACH ROW WHEN (old.deleted_at IS NULL AND new.deleted_at IS NOT NULL) EXECUTE FUNCTION task_comments_deleted_au();
CREATE TRIGGER task_comments_files_aud AFTER DELETE OR UPDATE ON task_comments FOR EACH ROW EXECUTE FUNCTION task_comments_files_aud();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_digest_log
create table task_digest_log (
  user_id uuid not null,
  day date not null,
  constraint task_digest_log_pkey PRIMARY KEY (user_id, day),
  constraint task_digest_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_events
create table task_events (
  id bigint default nextval('task_events_id_seq'::regclass) not null,
  task_id uuid not null,
  actor_id uuid,
  kind text not null,
  data jsonb default '{}'::jsonb not null,
  reason text,
  created_at timestamp with time zone default now() not null,
  constraint task_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_events_pkey PRIMARY KEY (id),
  constraint task_events_reason_check CHECK (reason IS NULL OR char_length(reason) <= 2000),
  constraint task_events_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX task_events_task_idx ON public.task_events USING btree (task_id, id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_files
create table task_files (
  id uuid default gen_random_uuid() not null,
  task_id uuid not null,
  path text not null,
  name text not null,
  mime text default 'application/octet-stream'::text not null,
  size bigint default 0 not null,
  width integer,
  height integer,
  uploaded_by uuid,
  created_at timestamp with time zone default now() not null,
  thumb_path text,
  constraint task_files_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 300),
  constraint task_files_path_check CHECK (char_length(path) >= 3 AND char_length(path) <= 500),
  constraint task_files_pkey PRIMARY KEY (id),
  constraint task_files_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_files_thumb_path_check CHECK (thumb_path IS NULL OR char_length(thumb_path) >= 3 AND char_length(thumb_path) <= 500),
  constraint task_files_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX task_files_path_idx ON public.task_files USING btree (path);
CREATE INDEX task_files_task_idx ON public.task_files USING btree (task_id, created_at);
CREATE INDEX task_files_thumb_path_idx ON public.task_files USING btree (thumb_path) WHERE (thumb_path IS NOT NULL);
-- RLS: включена
CREATE TRIGGER task_files_purge_ad AFTER DELETE ON task_files FOR EACH ROW EXECUTE FUNCTION task_files_purge_ad();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_members
create table task_members (
  task_id uuid not null,
  user_id uuid not null,
  role text not null,
  added_at timestamp with time zone default now() not null,
  added_by uuid,
  constraint task_members_added_by_fkey FOREIGN KEY (added_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_members_pkey PRIMARY KEY (task_id, user_id, role),
  constraint task_members_role_check CHECK (role = ANY (ARRAY['creator'::text, 'head'::text, 'assignee'::text, 'coassignee'::text, 'watcher'::text])),
  constraint task_members_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX task_members_assignee_uidx ON public.task_members USING btree (task_id) WHERE (role = 'assignee'::text);
CREATE UNIQUE INDEX task_members_creator_uidx ON public.task_members USING btree (task_id) WHERE (role = 'creator'::text);
CREATE UNIQUE INDEX task_members_head_uidx ON public.task_members USING btree (task_id) WHERE (role = 'head'::text);
CREATE INDEX task_members_user_idx ON public.task_members USING btree (user_id, role);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_plan_columns
create table task_plan_columns (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  title text not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  color text,
  constraint task_plan_columns_color_check CHECK (color IS NULL OR (color = ANY (palette_colors()))),
  constraint task_plan_columns_pkey PRIMARY KEY (id),
  constraint task_plan_columns_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 40),
  constraint task_plan_columns_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_plan_columns_user_idx ON public.task_plan_columns USING btree (user_id, sort_order);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_plan_items
create table task_plan_items (
  user_id uuid not null,
  task_id uuid not null,
  column_id uuid,
  sort_order integer default 0 not null,
  added boolean default false not null,
  updated_at timestamp with time zone default now() not null,
  constraint task_plan_items_column_id_fkey FOREIGN KEY (column_id) REFERENCES task_plan_columns(id) ON DELETE SET NULL,
  constraint task_plan_items_pkey PRIMARY KEY (user_id, task_id),
  constraint task_plan_items_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_plan_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_plan_items_task_idx ON public.task_plan_items USING btree (task_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_plan_stage_colors
create table task_plan_stage_colors (
  user_id uuid not null,
  stage text not null,
  color text not null,
  constraint task_plan_stage_colors_color_check CHECK (color = ANY (palette_colors())),
  constraint task_plan_stage_colors_pkey PRIMARY KEY (user_id, stage),
  constraint task_plan_stage_colors_stage_check CHECK (stage = ANY (ARRAY['inbox'::text, 'done'::text])),
  constraint task_plan_stage_colors_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_project_members
create table task_project_members (
  project_id uuid not null,
  user_id uuid not null,
  role text default 'member'::text not null,
  source text default 'manual'::text not null,
  added_at timestamp with time zone default now() not null,
  constraint task_project_members_pkey PRIMARY KEY (project_id, user_id),
  constraint task_project_members_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE CASCADE,
  constraint task_project_members_role_check CHECK (role = ANY (ARRAY['owner'::text, 'moderator'::text, 'member'::text])),
  constraint task_project_members_source_check CHECK (source = ANY (ARRAY['manual'::text, 'unit'::text])),
  constraint task_project_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_project_members_user_idx ON public.task_project_members USING btree (user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_project_order
create table task_project_order (
  user_id uuid not null,
  project_id uuid not null,
  sort_order integer not null,
  constraint task_project_order_pkey PRIMARY KEY (user_id, project_id),
  constraint task_project_order_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE CASCADE,
  constraint task_project_order_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_project_order_project_idx ON public.task_project_order USING btree (project_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_projects
create table task_projects (
  id uuid default gen_random_uuid() not null,
  title text not null,
  description text,
  color text,
  kind text default 'project'::text not null,
  visibility text default 'closed'::text not null,
  deadline_rule text default 'reason'::text not null,
  requires_review boolean default false not null,
  unit_id uuid,
  unit_scope text default 'all'::text not null,
  with_subunits boolean default true not null,
  chat_id uuid,
  archived_at timestamp with time zone,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  icon text,
  constraint task_projects_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chat_chats(id) ON DELETE SET NULL,
  constraint task_projects_color_check CHECK (color IS NULL OR color ~ '^#[0-9a-f]{6}$'::text),
  constraint task_projects_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_projects_deadline_rule_check CHECK (deadline_rule = ANY (ARRAY['free'::text, 'reason'::text, 'forbid'::text])),
  constraint task_projects_description_check CHECK (description IS NULL OR char_length(description) <= 2000),
  constraint task_projects_icon_check CHECK (icon IS NULL OR icon ~ '^[a-z0-9-]{1,32}$'::text),
  constraint task_projects_kind_check CHECK (kind = ANY (ARRAY['department'::text, 'city'::text, 'project'::text])),
  constraint task_projects_pkey PRIMARY KEY (id),
  constraint task_projects_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 120),
  constraint task_projects_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES org_units(id) ON DELETE SET NULL,
  constraint task_projects_unit_scope_check CHECK (unit_scope = ANY (ARRAY['all'::text, 'heads'::text])),
  constraint task_projects_visibility_check CHECK (visibility = ANY (ARRAY['closed'::text, 'open'::text]))
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_recurrences
create table task_recurrences (
  id uuid default gen_random_uuid() not null,
  owner_id uuid not null,
  rule jsonb not null,
  at_time time without time zone default '09:00:00'::time without time zone not null,
  tz text default 'Europe/Moscow'::text not null,
  mode text default 'wait'::text not null,
  active boolean default true not null,
  next_run_at timestamp with time zone,
  last_run_at timestamp with time zone,
  last_task_id uuid,
  last_error text,
  created_at timestamp with time zone default now() not null,
  task jsonb default '{}'::jsonb not null,
  constraint task_recurrences_last_task_id_fkey FOREIGN KEY (last_task_id) REFERENCES tasks(id) ON DELETE SET NULL,
  constraint task_recurrences_mode_check CHECK (mode = ANY (ARRAY['wait'::text, 'skip'::text])),
  constraint task_recurrences_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint task_recurrences_pkey PRIMARY KEY (id),
  constraint task_recurrences_rule_check CHECK (jsonb_typeof(rule) = 'object'::text),
  constraint task_recurrences_task_check CHECK (jsonb_typeof(task) = 'object'::text)
);
CREATE INDEX task_recurrences_due_idx ON public.task_recurrences USING btree (next_run_at) WHERE active;
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_reminders
create table task_reminders (
  id uuid default gen_random_uuid() not null,
  task_id uuid not null,
  user_id uuid not null,
  remind_at timestamp with time zone not null,
  before_minutes integer,
  sent_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  constraint task_reminders_before_minutes_check CHECK (before_minutes IS NULL OR before_minutes >= 1 AND before_minutes <= 43200),
  constraint task_reminders_pkey PRIMARY KEY (id),
  constraint task_reminders_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_reminders_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_reminders_due_idx ON public.task_reminders USING btree (remind_at) WHERE (sent_at IS NULL);
CREATE INDEX task_reminders_task_idx ON public.task_reminders USING btree (task_id, user_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_saved_filters
create table task_saved_filters (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  name text not null,
  params jsonb default '{}'::jsonb not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint task_saved_filters_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 60),
  constraint task_saved_filters_params_check CHECK (jsonb_typeof(params) = 'object'::text),
  constraint task_saved_filters_pkey PRIMARY KEY (id),
  constraint task_saved_filters_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX task_saved_filters_user_idx ON public.task_saved_filters USING btree (user_id, sort_order);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_stages
create table task_stages (
  id uuid default gen_random_uuid() not null,
  project_id uuid not null,
  title text not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  sort_mode text default 'deadline'::text not null,
  color text,
  constraint task_stages_color_check CHECK (color IS NULL OR (color = ANY (palette_colors()))),
  constraint task_stages_pkey PRIMARY KEY (id),
  constraint task_stages_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE CASCADE,
  constraint task_stages_sort_mode_check CHECK (sort_mode = ANY (ARRAY['deadline'::text, 'created'::text])),
  constraint task_stages_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 60)
);
CREATE INDEX task_stages_project_idx ON public.task_stages USING btree (project_id, sort_order);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_tag_links
create table task_tag_links (
  task_id uuid not null,
  tag_id uuid not null,
  added_by uuid,
  added_at timestamp with time zone default now() not null,
  constraint task_tag_links_added_by_fkey FOREIGN KEY (added_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_tag_links_pkey PRIMARY KEY (task_id, tag_id),
  constraint task_tag_links_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES task_tags(id) ON DELETE CASCADE,
  constraint task_tag_links_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX task_tag_links_tag_idx ON public.task_tag_links USING btree (tag_id);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_tags
create table task_tags (
  id uuid default gen_random_uuid() not null,
  name text not null,
  color text,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  constraint task_tags_color_check CHECK (color IS NULL OR (color = ANY (palette_colors()))),
  constraint task_tags_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_tags_name_check CHECK (char_length(name) >= 1 AND char_length(name) <= 40),
  constraint task_tags_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX task_tags_name_uidx ON public.task_tags USING btree (lower(name));
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_template_targets
create table task_template_targets (
  id uuid default gen_random_uuid() not null,
  template_id uuid not null,
  target_role_id uuid,
  target_unit_id uuid,
  target_user_id uuid,
  constraint task_template_targets_one_check CHECK (num_nonnulls(target_role_id, target_unit_id, target_user_id) = 1),
  constraint task_template_targets_pkey PRIMARY KEY (id),
  constraint task_template_targets_target_role_id_fkey FOREIGN KEY (target_role_id) REFERENCES access_roles(id) ON DELETE CASCADE,
  constraint task_template_targets_target_unit_id_fkey FOREIGN KEY (target_unit_id) REFERENCES org_units(id) ON DELETE CASCADE,
  constraint task_template_targets_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint task_template_targets_template_id_fkey FOREIGN KEY (template_id) REFERENCES task_templates(id) ON DELETE CASCADE
);
CREATE INDEX task_template_targets_role_idx ON public.task_template_targets USING btree (target_role_id) WHERE (target_role_id IS NOT NULL);
CREATE UNIQUE INDEX task_template_targets_uidx ON public.task_template_targets USING btree (template_id, COALESCE(target_role_id, target_unit_id, target_user_id));
CREATE INDEX task_template_targets_unit_idx ON public.task_template_targets USING btree (target_unit_id) WHERE (target_unit_id IS NOT NULL);
CREATE INDEX task_template_targets_user_idx ON public.task_template_targets USING btree (target_user_id) WHERE (target_user_id IS NOT NULL);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_templates
create table task_templates (
  id uuid default gen_random_uuid() not null,
  owner_id uuid,
  scope text default 'personal'::text not null,
  project_id uuid,
  name text not null,
  task jsonb default '{}'::jsonb not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  description text,
  required text[] default '{}'::text[] not null,
  created_by uuid,
  updated_by uuid,
  icon text,
  color text,
  constraint task_templates_color_check CHECK (color IS NULL OR (color = ANY (palette_colors()))),
  constraint task_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint task_templates_description_check CHECK (description IS NULL OR char_length(description) <= 5000),
  constraint task_templates_icon_check CHECK (icon IS NULL OR icon ~ '^[a-z0-9-]{1,32}$'::text),
  constraint task_templates_name_check CHECK (char_length(btrim(name)) >= 1 AND char_length(btrim(name)) <= 120),
  constraint task_templates_owner_check CHECK ((scope = 'personal'::text) = (owner_id IS NOT NULL)),
  constraint task_templates_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint task_templates_pkey PRIMARY KEY (id),
  constraint task_templates_project_check CHECK ((scope = 'project'::text) = (project_id IS NOT NULL)),
  constraint task_templates_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE CASCADE,
  constraint task_templates_required_check CHECK (required <@ ARRAY['assignee'::text, 'head'::text, 'coassignees'::text, 'watchers'::text, 'deadline'::text, 'project'::text, 'tags'::text, 'description'::text, 'checklists'::text, 'files'::text]),
  constraint task_templates_scope_check CHECK (scope = ANY (ARRAY['personal'::text, 'project'::text, 'shared'::text, 'custom'::text])),
  constraint task_templates_task_check CHECK (jsonb_typeof(task) = 'object'::text),
  constraint task_templates_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX task_templates_files_idx ON public.task_templates USING gin (((task -> 'files'::text)) jsonb_path_ops);
CREATE INDEX task_templates_owner_idx ON public.task_templates USING btree (owner_id);
CREATE INDEX task_templates_project_idx ON public.task_templates USING btree (project_id) WHERE (project_id IS NOT NULL);
-- RLS: включена
CREATE TRIGGER task_templates_files_aud AFTER DELETE OR UPDATE OF task ON task_templates FOR EACH ROW EXECUTE FUNCTION task_templates_files_aud();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица task_user_state
create table task_user_state (
  task_id uuid not null,
  user_id uuid not null,
  notify text default 'all'::text not null,
  seen_at timestamp with time zone,
  constraint task_user_state_notify_check CHECK (notify = ANY (ARRAY['all'::text, 'mine'::text, 'none'::text])),
  constraint task_user_state_pkey PRIMARY KEY (task_id, user_id),
  constraint task_user_state_task_id_fkey FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  constraint task_user_state_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица tasks
create table tasks (
  id uuid default gen_random_uuid() not null,
  number bigint default nextval('tasks_number_seq'::regclass) not null,
  title text not null,
  description jsonb,
  description_text text default ''::text not null,
  status text default 'new'::text not null,
  urgent boolean default false not null,
  deadline timestamp with time zone,
  requires_review boolean default false not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  activity_at timestamp with time zone default now() not null,
  completed_at timestamp with time zone,
  batch_id uuid,
  soon_notified_at timestamp with time zone,
  overdue_notified_at timestamp with time zone,
  bitrix_id bigint,
  search tsvector,
  project_id uuid,
  stage_id uuid,
  recurrence_id uuid,
  parent_id uuid,
  source_chat_id uuid,
  source_seq bigint,
  result_required boolean default false not null,
  result_text text,
  result_by uuid,
  result_at timestamp with time zone,
  constraint tasks_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint tasks_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES tasks(id) ON DELETE SET NULL,
  constraint tasks_parent_self_check CHECK (parent_id IS DISTINCT FROM id),
  constraint tasks_pkey PRIMARY KEY (id),
  constraint tasks_project_id_fkey FOREIGN KEY (project_id) REFERENCES task_projects(id) ON DELETE SET NULL,
  constraint tasks_result_by_fkey FOREIGN KEY (result_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint tasks_result_text_check CHECK (result_text IS NULL OR char_length(result_text) >= 1 AND char_length(result_text) <= 5000),
  constraint tasks_source_chat_id_fkey FOREIGN KEY (source_chat_id) REFERENCES chat_chats(id) ON DELETE SET NULL,
  constraint tasks_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES task_stages(id) ON DELETE SET NULL,
  constraint tasks_status_check CHECK (status = ANY (ARRAY['new'::text, 'in_progress'::text, 'review'::text, 'done'::text, 'deferred'::text, 'cancelled'::text])),
  constraint tasks_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 300)
);
CREATE INDEX tasks_batch_idx ON public.tasks USING btree (batch_id) WHERE (batch_id IS NOT NULL);
CREATE UNIQUE INDEX tasks_bitrix_uidx ON public.tasks USING btree (bitrix_id) WHERE (bitrix_id IS NOT NULL);
CREATE UNIQUE INDEX tasks_number_uidx ON public.tasks USING btree (number);
CREATE INDEX tasks_open_deadline_idx ON public.tasks USING btree (deadline) WHERE (status <> ALL (ARRAY['done'::text, 'cancelled'::text]));
CREATE INDEX tasks_parent_idx ON public.tasks USING btree (parent_id) WHERE (parent_id IS NOT NULL);
CREATE INDEX tasks_project_idx ON public.tasks USING btree (project_id) WHERE (project_id IS NOT NULL);
CREATE INDEX tasks_recurrence_idx ON public.tasks USING btree (recurrence_id, created_at DESC) WHERE (recurrence_id IS NOT NULL);
CREATE INDEX tasks_search_idx ON public.tasks USING gin (search);
CREATE INDEX tasks_source_chat_idx ON public.tasks USING btree (source_chat_id) WHERE (source_chat_id IS NOT NULL);
CREATE INDEX tasks_stage_idx ON public.tasks USING btree (stage_id) WHERE (stage_id IS NOT NULL);
-- RLS: включена
CREATE TRIGGER tasks_cleanup_ad AFTER DELETE ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_cleanup_ad();
CREATE TRIGGER tasks_done_stage_bu BEFORE UPDATE OF status ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_done_stage_bu();
CREATE TRIGGER tasks_project_move_guard_bu BEFORE UPDATE OF project_id ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_project_move_guard();
CREATE TRIGGER tasks_reopen_plan_au AFTER UPDATE OF status ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_reopen_plan_au();
CREATE TRIGGER tasks_search_biu BEFORE INSERT OR UPDATE OF title, description ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_search_biu();
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица trainer_bank_details
create table trainer_bank_details (
  trainer_id uuid not null,
  bank text,
  account_number text,
  account_holder text,
  updated_at timestamp with time zone default now() not null,
  constraint trainer_bank_details_account_number_check CHECK (account_number ~ '^GE[0-9]{2}[A-Z]{2}[0-9]{16}$'::text),
  constraint trainer_bank_details_bank_check CHECK (bank = ANY (ARRAY['bog'::text, 'tbc'::text, 'credo'::text])),
  constraint trainer_bank_details_pkey PRIMARY KEY (trainer_id),
  constraint trainer_bank_details_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "trainer_bank_details staff" on trainer_bank_details for all to authenticated
  using (can_manage_employee(auth.uid(), trainer_id))
  with check (can_manage_employee(auth.uid(), trainer_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица trainer_comments
create table trainer_comments (
  id uuid default gen_random_uuid() not null,
  client_id uuid not null,
  trainer_id uuid,
  author_id uuid,
  author_name text,
  body text not null,
  created_at timestamp with time zone default now() not null,
  constraint trainer_comments_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint trainer_comments_body_check CHECK (length(btrim(body)) >= 1 AND length(btrim(body)) <= 4000),
  constraint trainer_comments_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  constraint trainer_comments_pkey PRIMARY KEY (id),
  constraint trainer_comments_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE SET NULL
);
CREATE INDEX trainer_comments_client_idx ON public.trainer_comments USING btree (client_id, created_at DESC);
-- RLS: включена
create policy "trainer_comments staff read" on trainer_comments for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM clients c
  WHERE c.id = trainer_comments.client_id AND (c.studio_id = ANY ((( SELECT auth_network_studio_ids() AS auth_network_studio_ids))::uuid[])))));
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица trainer_pay_rates
create table trainer_pay_rates (
  trainer_id uuid not null,
  admin_shift_enabled boolean default false not null,
  admin_shift_rate numeric(10,2),
  group_training_enabled boolean default false not null,
  group_training_rate numeric(10,2),
  personal_training_enabled boolean default false not null,
  personal_training_rate numeric(10,2),
  updated_at timestamp with time zone default now() not null,
  pay_format text default 'classic'::text not null,
  trial_sale_bonus numeric(10,2),
  sales_percent numeric(5,2),
  constraint trainer_pay_rates_admin_shift_rate_check CHECK (admin_shift_rate >= 0::numeric),
  constraint trainer_pay_rates_format_check CHECK ((pay_format = ANY (ARRAY['classic'::text, 'progressive'::text])) AND (trial_sale_bonus IS NULL OR trial_sale_bonus >= 0::numeric)),
  constraint trainer_pay_rates_group_training_rate_check CHECK (group_training_rate >= 0::numeric),
  constraint trainer_pay_rates_personal_training_rate_check CHECK (personal_training_rate >= 0::numeric),
  constraint trainer_pay_rates_pkey PRIMARY KEY (trainer_id),
  constraint trainer_pay_rates_sales_percent_check CHECK (sales_percent IS NULL OR sales_percent >= 0::numeric AND sales_percent <= 100::numeric),
  constraint trainer_pay_rates_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
-- RLS: включена
create policy "trainer_pay_rates staff" on trainer_pay_rates for all to authenticated
  using (can_manage_employee(auth.uid(), trainer_id))
  with check (can_manage_employee(auth.uid(), trainer_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица trainer_pay_scheme_workouts
create table trainer_pay_scheme_workouts (
  trainer_id uuid not null,
  workout_id uuid not null,
  scheme_id uuid not null,
  constraint trainer_pay_scheme_workouts_pkey PRIMARY KEY (trainer_id, workout_id),
  constraint trainer_pay_scheme_workouts_scheme_id_fkey FOREIGN KEY (scheme_id) REFERENCES trainer_pay_schemes(id) ON DELETE CASCADE,
  constraint trainer_pay_scheme_workouts_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE,
  constraint trainer_pay_scheme_workouts_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);
CREATE INDEX trainer_pay_scheme_workouts_scheme_idx ON public.trainer_pay_scheme_workouts USING btree (scheme_id);
-- RLS: включена
create policy "trainer_pay_scheme_workouts staff" on trainer_pay_scheme_workouts for all to authenticated
  using (can_manage_employee(( SELECT auth.uid() AS uid), trainer_id))
  with check (can_manage_employee(( SELECT auth.uid() AS uid), trainer_id));
CREATE TRIGGER trainer_pay_scheme_workouts_biu BEFORE INSERT OR UPDATE ON trainer_pay_scheme_workouts FOR EACH ROW EXECUTE FUNCTION trainer_pay_scheme_workouts_bi();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица trainer_pay_schemes
create table trainer_pay_schemes (
  id uuid default gen_random_uuid() not null,
  trainer_id uuid not null,
  name text not null,
  is_default boolean default false not null,
  min_amount numeric(10,2) default 0 not null,
  min_up_to integer default 0 not null,
  per_person numeric(10,2) default 0 not null,
  bonuses jsonb default '[]'::jsonb not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint trainer_pay_schemes_pkey PRIMARY KEY (id),
  constraint trainer_pay_schemes_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE,
  constraint trainer_pay_schemes_values_check CHECK (length(btrim(name)) >= 1 AND length(btrim(name)) <= 60 AND min_amount >= 0::numeric AND per_person >= 0::numeric AND min_up_to >= 0 AND min_up_to <= 100 AND jsonb_typeof(bonuses) = 'array'::text)
);
CREATE UNIQUE INDEX trainer_pay_schemes_one_default ON public.trainer_pay_schemes USING btree (trainer_id) WHERE is_default;
CREATE INDEX trainer_pay_schemes_trainer_idx ON public.trainer_pay_schemes USING btree (trainer_id);
-- RLS: включена
create policy "trainer_pay_schemes staff" on trainer_pay_schemes for all to authenticated
  using (can_manage_employee(( SELECT auth.uid() AS uid), trainer_id))
  with check (can_manage_employee(( SELECT auth.uid() AS uid), trainer_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица trainer_reviews
create table trainer_reviews (
  trainer_id uuid not null,
  user_id uuid not null,
  rating smallint not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint trainer_reviews_pkey PRIMARY KEY (trainer_id, user_id),
  constraint trainer_reviews_rating_check CHECK (rating >= 1 AND rating <= 5),
  constraint trainer_reviews_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE,
  constraint trainer_reviews_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE INDEX trainer_reviews_user_idx ON public.trainer_reviews USING btree (user_id);
-- RLS: включена
create policy "trainer_reviews own insert" on trainer_reviews for insert to authenticated
  with check (user_id = auth.uid() AND client_can_rate_trainer(trainer_id));
create policy "trainer_reviews own select" on trainer_reviews for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
create policy "trainer_reviews own update" on trainer_reviews for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() AND client_can_rate_trainer(trainer_id));
CREATE TRIGGER trainer_reviews_refresh_rating AFTER INSERT OR DELETE OR UPDATE ON trainer_reviews FOR EACH ROW EXECUTE FUNCTION trainer_reviews_refresh_rating();
CREATE TRIGGER trainer_reviews_touch BEFORE INSERT OR UPDATE ON trainer_reviews FOR EACH ROW EXECUTE FUNCTION trainer_reviews_touch();
-- права anon: нет
-- права authenticated: insert, select, update

-- ======================================================================
-- Таблица trainer_studios
create table trainer_studios (
  trainer_id uuid not null,
  studio_id uuid not null,
  created_at timestamp with time zone default now() not null,
  constraint trainer_studios_pkey PRIMARY KEY (trainer_id, studio_id),
  constraint trainer_studios_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint trainer_studios_trainer_id_fkey FOREIGN KEY (trainer_id) REFERENCES trainers(id) ON DELETE CASCADE
);
CREATE INDEX trainer_studios_studio_idx ON public.trainer_studios USING btree (studio_id);
-- RLS: включена
create policy "trainer_studios client browse" on trainer_studios for select to authenticated
  using (studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[]));
create policy "trainer_studios select" on trainer_studios for select to authenticated
  using (( SELECT is_staff(auth.uid()) AS is_staff) OR studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)));
create policy "trainer_studios staff delete" on trainer_studios for delete to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND ( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
create policy "trainer_studios staff insert" on trainer_studios for insert to authenticated
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND can_manage_employee(( SELECT auth.uid() AS uid), trainer_id));
create policy "trainer_studios staff update" on trainer_studios for update to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND can_manage_employee(( SELECT auth.uid() AS uid), trainer_id))
  with check ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND can_manage_employee(( SELECT auth.uid() AS uid), trainer_id));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица trainers
create table trainers (
  id uuid default gen_random_uuid() not null,
  full_name text not null,
  photo_url text,
  gender text,
  specialization text,
  bio text,
  telegram text,
  whatsapp text,
  instagram text,
  facebook text,
  tiktok text,
  role text default 'trainer'::text not null,
  created_at timestamp with time zone default now() not null,
  rating_base_avg numeric(3,2),
  rating_base_count integer default 0 not null,
  rating_avg numeric(3,2),
  rating_count integer default 0 not null,
  tip_url text,
  translations jsonb default '{}'::jsonb not null,
  constraint trainers_gender_check CHECK ((gender = ANY (ARRAY['male'::text, 'female'::text])) OR gender IS NULL),
  constraint trainers_pkey PRIMARY KEY (id),
  constraint trainers_rating_base_check CHECK (rating_base_count >= 0 AND (rating_base_avg IS NULL OR rating_base_avg >= 1::numeric AND rating_base_avg <= 5::numeric) AND (rating_base_count = 0 OR rating_base_avg IS NOT NULL)),
  constraint trainers_role_check CHECK (role = ANY (ARRAY['trainer'::text, 'admin'::text, 'senior_admin'::text, 'masseur'::text])),
  constraint trainers_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
-- RLS: включена
create policy "trainers client browse" on trainers for select to authenticated
  using ((EXISTS ( SELECT 1
   FROM trainer_studios ts
  WHERE ts.trainer_id = trainers.id AND (ts.studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[])))));
create policy "trainers select" on trainers for select to authenticated
  using (( SELECT is_staff(auth.uid()) AS is_staff) OR (EXISTS ( SELECT 1
   FROM trainer_studios ts
  WHERE ts.trainer_id = trainers.id AND ts.studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)))));
create policy "trainers staff delete" on trainers for delete to authenticated
  using (can_manage_employee(( SELECT auth.uid() AS uid), id));
create policy "trainers staff insert" on trainers for insert to authenticated
  with check (( SELECT has_admin_section(auth.uid(), 'staff'::text) AS has_admin_section));
create policy "trainers staff update" on trainers for update to authenticated
  using (can_manage_employee(( SELECT auth.uid() AS uid), id))
  with check (can_manage_employee(( SELECT auth.uid() AS uid), id));
CREATE TRIGGER trainers_files_purge_aud AFTER DELETE OR UPDATE OF photo_url ON trainers FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('trainer-photos', 'photo_url');
CREATE TRIGGER trainers_rating_calc BEFORE INSERT OR UPDATE ON trainers FOR EACH ROW EXECUTE FUNCTION trainers_rating_calc();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица user_roles
create table user_roles (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  studio_id uuid not null,
  role app_role not null,
  created_at timestamp with time zone default now() not null,
  constraint user_roles_pkey PRIMARY KEY (id),
  constraint user_roles_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint user_roles_user_id_studio_id_role_key UNIQUE (user_id, studio_id, role)
);
CREATE INDEX user_roles_studio_id_idx ON public.user_roles USING btree (studio_id);
CREATE INDEX user_roles_studio_id_idx1 ON public.user_roles USING btree (studio_id);
CREATE INDEX user_roles_studio_id_idx2 ON public.user_roles USING btree (studio_id);
-- RLS: включена
create policy "user_roles self or trainer select" on user_roles for select to authenticated
  using (user_id = (( SELECT auth.uid() AS uid)) OR (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])));
CREATE TRIGGER chat_sources_resync_roles_aiud AFTER INSERT OR DELETE OR UPDATE ON user_roles FOR EACH STATEMENT EXECUTE FUNCTION chat_sources_resync_all();
CREATE TRIGGER user_roles_staff_home_studio AFTER INSERT OR UPDATE OF role, studio_id ON user_roles FOR EACH ROW EXECUTE FUNCTION staff_profile_home_studio();
CREATE TRIGGER user_roles_staff_passwordless AFTER INSERT OR UPDATE OF role ON user_roles FOR EACH ROW EXECUTE FUNCTION clear_staff_password();
-- права anon: нет
-- права authenticated: select

-- ======================================================================
-- Таблица work_calendar
create table work_calendar (
  day date not null,
  kind text not null,
  updated_at timestamp with time zone default now() not null,
  constraint work_calendar_kind_check CHECK (kind = ANY (ARRAY['work'::text, 'off'::text, 'short'::text])),
  constraint work_calendar_pkey PRIMARY KEY (day)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица work_calendar_years
create table work_calendar_years (
  year integer not null,
  source text not null,
  loaded_at timestamp with time zone default now() not null,
  constraint work_calendar_years_pkey PRIMARY KEY (year)
);
-- RLS: включена
-- права anon: нет
-- права authenticated: нет

-- ======================================================================
-- Таблица workday_checks
create table workday_checks (
  item_id uuid not null,
  day date not null,
  studio_id uuid not null,
  checked_by uuid,
  checked_by_name text,
  checked_at timestamp with time zone default now() not null,
  constraint workday_checks_checked_by_fkey FOREIGN KEY (checked_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  constraint workday_checks_item_id_fkey FOREIGN KEY (item_id) REFERENCES workday_items(id) ON DELETE CASCADE,
  constraint workday_checks_pkey PRIMARY KEY (item_id, day),
  constraint workday_checks_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE
);
CREATE INDEX workday_checks_studio_day_idx ON public.workday_checks USING btree (studio_id, day);
-- RLS: включена
create policy "workday_checks staff delete today" on workday_checks for delete to authenticated
  using ((studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[])) AND day = workday_today_in(studio_id));
create policy "workday_checks staff insert" on workday_checks for insert to authenticated
  with check (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
create policy "workday_checks staff read" on workday_checks for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER workday_checks_bi BEFORE INSERT ON workday_checks FOR EACH ROW EXECUTE FUNCTION workday_checks_bi();
-- права anon: нет
-- права authenticated: delete, insert, select

-- ======================================================================
-- Таблица workday_items
create table workday_items (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  section_id uuid not null,
  title text not null,
  details text,
  due_time time without time zone,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  start_time time without time zone,
  details_expanded boolean default false not null,
  constraint workday_items_details_check CHECK (details IS NULL OR char_length(details) <= 10000),
  constraint workday_items_pkey PRIMARY KEY (id),
  constraint workday_items_section_id_fkey FOREIGN KEY (section_id) REFERENCES workday_sections(id) ON DELETE CASCADE,
  constraint workday_items_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint workday_items_time_range_check CHECK (start_time IS NULL OR due_time IS NOT NULL AND start_time <= due_time),
  constraint workday_items_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 500),
  constraint workday_items_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX workday_items_section_idx ON public.workday_items USING btree (section_id, sort_order);
CREATE INDEX workday_items_studio_idx ON public.workday_items USING btree (studio_id);
-- RLS: включена
create policy "workday_items owner write" on workday_items for all to authenticated
  using (studio_id = ANY ((( SELECT auth_owner_studio_ids() AS auth_owner_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_owner_studio_ids() AS auth_owner_studio_ids))::uuid[]));
create policy "workday_items staff read" on workday_items for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER workday_items_biu BEFORE INSERT OR UPDATE ON workday_items FOR EACH ROW EXECUTE FUNCTION workday_items_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица workday_sections
create table workday_sections (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  title text not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint workday_sections_pkey PRIMARY KEY (id),
  constraint workday_sections_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint workday_sections_title_check CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 120)
);
CREATE INDEX workday_sections_studio_idx ON public.workday_sections USING btree (studio_id, sort_order);
-- RLS: включена
create policy "workday_sections owner write" on workday_sections for all to authenticated
  using (studio_id = ANY ((( SELECT auth_owner_studio_ids() AS auth_owner_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_owner_studio_ids() AS auth_owner_studio_ids))::uuid[]));
create policy "workday_sections staff read" on workday_sections for select to authenticated
  using (studio_id = ANY ((( SELECT auth_staff_studio_ids() AS auth_staff_studio_ids))::uuid[]));
CREATE TRIGGER workday_sections_biu BEFORE INSERT OR UPDATE ON workday_sections FOR EACH ROW EXECUTE FUNCTION workday_sections_biu();
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица workout_capacities
create table workout_capacities (
  workout_id uuid not null,
  studio_id uuid not null,
  capacity integer,
  updated_at timestamp with time zone default now() not null,
  constraint workout_capacities_capacity_check CHECK (capacity IS NULL OR capacity >= 0),
  constraint workout_capacities_pkey PRIMARY KEY (workout_id, studio_id),
  constraint workout_capacities_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint workout_capacities_workout_id_fkey FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
);
CREATE INDEX workout_capacities_studio_idx ON public.workout_capacities USING btree (studio_id);
-- RLS: включена
create policy "workout_capacities read" on workout_capacities for select to authenticated
  using (true);
create policy "workout_capacities staff write" on workout_capacities for all to authenticated
  using (is_trainer(auth.uid(), studio_id) AND (EXISTS ( SELECT 1
   FROM workouts w
  WHERE w.id = workout_capacities.workout_id AND can_manage_catalog(auth.uid(), w.studio_id))))
  with check (is_trainer(auth.uid(), studio_id) AND (EXISTS ( SELECT 1
   FROM workouts w
  WHERE w.id = workout_capacities.workout_id AND can_manage_catalog(auth.uid(), w.studio_id))));
-- права anon: нет
-- права authenticated: delete, insert, select, update

-- ======================================================================
-- Таблица workouts
create table workouts (
  id uuid default gen_random_uuid() not null,
  studio_id uuid not null,
  name text not null,
  description text,
  photo_url text,
  created_at timestamp with time zone default now() not null,
  capacity integer,
  met_value numeric(4,2),
  type text,
  color text,
  translations jsonb default '{}'::jsonb not null,
  constraint workouts_capacity_positive CHECK (capacity IS NULL OR capacity >= 0),
  constraint workouts_color_hex CHECK (color IS NULL OR color ~ '^#[0-9a-f]{6}$'::text),
  constraint workouts_met_value_positive CHECK (met_value IS NULL OR met_value > 0::numeric),
  constraint workouts_pkey PRIMARY KEY (id),
  constraint workouts_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE,
  constraint workouts_translations_object CHECK (jsonb_typeof(translations) = 'object'::text)
);
CREATE INDEX workouts_studio_idx ON public.workouts USING btree (studio_id);
-- RLS: включена
create policy "workouts client browse" on workouts for select to authenticated
  using (studio_id = ANY ((( SELECT auth_browse_studio_ids() AS auth_browse_studio_ids))::uuid[]));
create policy "workouts studio select" on workouts for select to authenticated
  using (studio_id = (( SELECT current_studio_id(auth.uid()) AS current_studio_id)));
create policy "workouts trainer write" on workouts for all to authenticated
  using (studio_id = ANY ((( SELECT auth_catalog_studio_ids() AS auth_catalog_studio_ids))::uuid[]))
  with check (studio_id = ANY ((( SELECT auth_catalog_studio_ids() AS auth_catalog_studio_ids))::uuid[]));
CREATE TRIGGER workouts_files_purge_aud AFTER DELETE OR UPDATE OF photo_url ON workouts FOR EACH ROW EXECUTE FUNCTION storage_columns_purge_aud('workout-photos', 'photo_url');
-- права anon: нет
-- права authenticated: delete, insert, select, update
