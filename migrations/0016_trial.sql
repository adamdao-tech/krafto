-- Zkušební verze na 14 dní (3 nabídky, 15 dotazů na AI). Po datu trial_until nejde ve zkušební verzi
-- založit novou nabídku ani použít AI, hotové nabídky zůstávají. NULL = zkušební doba není (vypršelé předplatné).
ALTER TABLE tenants ADD COLUMN trial_until TEXT;
-- Stávající zkušební účty dostanou 14 dní ode dne nasazení.
UPDATE tenants SET trial_until = date('now', '+14 days') WHERE plan = 'free';
