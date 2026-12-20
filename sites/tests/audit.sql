SELECT tx_id FROM ledger_entries GROUP BY tx_id HAVING sum(delta_micro_emp)<>0 OR count(*)<>2;
SELECT user_id FROM wallets WHERE available_micro_emp<0 OR reserved_micro_emp<0;
SELECT account FROM ledger_entries WHERE account LIKE 'esc:%' GROUP BY account HAVING sum(delta_micro_emp)<0;
SELECT r FROM movements WHERE kind='mine' GROUP BY r HAVING count(*)>1 OR max(amount)>50000000;
SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name;
SELECT page_count*page_size AS db_bytes FROM pragma_page_count,pragma_page_size;
