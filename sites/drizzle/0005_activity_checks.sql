-- Only aggregate results from read-only checks. No identity or content.
CREATE TABLE activity_checks AS SELECT unixepoch() AS checked_at,
(SELECT count(*) FROM (SELECT tx_id FROM ledger_entries GROUP BY tx_id HAVING sum(delta_micro_emp)<>0 OR count(*)<>2)) AS violations_1,
(SELECT count(*) FROM (SELECT user_id FROM wallets WHERE available_micro_emp<0 OR reserved_micro_emp<0)) AS violations_2,
(SELECT count(*) FROM (SELECT account FROM ledger_entries WHERE account LIKE 'esc:%' GROUP BY account HAVING sum(delta_micro_emp)<0)) AS violations_3,
(SELECT count(*) FROM (SELECT r FROM movements WHERE kind='mine' GROUP BY r HAVING count(*)>1 OR max(amount)>50000000)) AS violations_4,
(SELECT group_concat(name, ',') FROM (SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name)) AS triggers,
(SELECT count(*) FROM movements) AS movement_count,
(SELECT count(*) FROM users) AS account_count,
(SELECT count(*) FROM reports) AS reports_total,
(SELECT count(*) FROM reports r JOIN audit_logs a ON a.ref=r.id AND a.action='report' AND a.actor=r.u) AS reports_logged,
(SELECT count(*) FROM movements WHERE kind='grant' AND amount=20000000) AS starter_grants,
(SELECT count(*) FROM movements WHERE kind='release' AND amount=5000000) AS released_five,
(SELECT count(*) FROM movements WHERE kind='mine') AS awards;
