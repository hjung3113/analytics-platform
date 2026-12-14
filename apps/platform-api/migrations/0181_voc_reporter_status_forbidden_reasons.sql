-- Issue #4037 (5-06): seed forbidden_reason rows for every remaining disallowed
-- non-self transition in voc.reporter_facing_status_transitions so the UI never
-- falls back to a bare "차단됨" label. Existing allowed transitions and seeded
-- reasons from migration 0010 are untouched.
INSERT INTO "voc"."reporter_facing_status_transitions" ("from_status","to_status","allowed","forbidden_reason") VALUES
  -- received (allowed: reviewing, closed; seeded forbidden: resolved, prep)
  ('received','assigned', false,'먼저 검토를 시작해야 합니다.'),
  ('received','progress', false,'먼저 검토를 시작해야 합니다.'),
  ('received','reopened', false,'해결됨 또는 종료됨 상태에서만 다시 처리 중으로 전환할 수 있습니다.'),
  -- reviewing (allowed: assigned, progress, closed; seeded forbidden: resolved)
  ('reviewing','received',false,'다시 접수 상태로 돌릴 수 없습니다.'),
  ('reviewing','prep',    false,'처리를 시작한 뒤에 해결 준비 중으로 바꿀 수 있습니다.'),
  ('reviewing','reopened',false,'해결됨 또는 종료됨 상태에서만 다시 처리 중으로 전환할 수 있습니다.'),
  -- assigned (allowed: progress, closed; seeded forbidden: resolved, received)
  ('assigned','reviewing',false,'이미 담당자가 배정되어 검토 중으로 되돌릴 수 없습니다.'),
  ('assigned','prep',     false,'처리를 시작한 뒤에 해결 준비 중으로 바꿀 수 있습니다.'),
  ('assigned','reopened', false,'해결됨 또는 종료됨 상태에서만 다시 처리 중으로 전환할 수 있습니다.'),
  -- progress (allowed: prep, resolved, closed; seeded forbidden: received)
  ('progress','reviewing',false,'이미 처리 중이어서 검토 중으로 되돌릴 수 없습니다.'),
  ('progress','assigned', false,'이미 처리 중이어서 담당자 배정 단계로 되돌릴 수 없습니다.'),
  ('progress','reopened', false,'해결됨 또는 종료됨 상태에서만 다시 처리 중으로 전환할 수 있습니다.'),
  -- prep (allowed: resolved, progress, closed; seeded forbidden: received)
  ('prep','reviewing',    false,'이미 해결 준비 중이어서 검토 중으로 되돌릴 수 없습니다.'),
  ('prep','assigned',     false,'이미 해결 준비 중이어서 담당자 배정 단계로 되돌릴 수 없습니다.'),
  ('prep','reopened',     false,'해결됨 또는 종료됨 상태에서만 다시 처리 중으로 전환할 수 있습니다.'),
  -- resolved (allowed: closed, reopened)
  ('resolved','received', false,'다시 접수 상태로 돌릴 수 없습니다.'),
  ('resolved','reviewing',false,'이미 해결된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('resolved','assigned', false,'이미 해결된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('resolved','progress', false,'이미 해결된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('resolved','prep',     false,'이미 해결된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  -- reopened (allowed: progress, resolved, closed)
  ('reopened','received', false,'다시 접수 상태로 돌릴 수 없습니다.'),
  ('reopened','reviewing',false,'다시 처리 중인 건은 검토 중으로 되돌릴 수 없습니다.'),
  ('reopened','assigned', false,'다시 처리 중인 건은 담당자 배정 단계로 되돌릴 수 없습니다.'),
  ('reopened','prep',     false,'처리를 시작한 뒤에 해결 준비 중으로 바꿀 수 있습니다.'),
  -- closed (allowed: reopened; seeded forbidden: resolved)
  ('closed','received',   false,'다시 접수 상태로 돌릴 수 없습니다.'),
  ('closed','reviewing',  false,'이미 종료된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('closed','assigned',   false,'이미 종료된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('closed','progress',   false,'이미 종료된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.'),
  ('closed','prep',       false,'이미 종료된 건입니다. 다시 작업하려면 먼저 다시 처리 중으로 전환하세요.')
ON CONFLICT ("from_status","to_status") DO NOTHING;
