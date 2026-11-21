-- Every vendor (supplier) gets a code, generated automatically when it is created:
--   VEN-<first letter of each word of the name>-<running number>, e.g. Malabar Meat Traders = VEN-MMT-00003.
-- A single-word name uses its first two letters (Amul = VEN-AM-00007); at most four letters are used.
-- The number is the supplier's own row id, so it always counts up and two people saving at the same time
-- can never get the same code. Suppliers that already exist are numbered in the order they were added.
ALTER TABLE suppliers ADD COLUMN code VARCHAR(40) NULL AFTER id;

UPDATE suppliers s
LEFT JOIN (
  SELECT t.id,
         CASE WHEN COUNT(*) = 1 THEN UPPER(LEFT(MAX(t.word), 2))
              ELSE UPPER(LEFT(GROUP_CONCAT(LEFT(t.word, 1) ORDER BY t.ord SEPARATOR ''), 4)) END AS letters
    FROM (
      SELECT s2.id, w.ord, w.word
        FROM suppliers s2
        JOIN JSON_TABLE(
               CONCAT('["', REPLACE(TRIM(REGEXP_REPLACE(s2.name, '[^[:alnum:] ]', '')), ' ', '","'), '"]'),
               '$[*]' COLUMNS (ord FOR ORDINALITY, word VARCHAR(150) PATH '$')
             ) w
       WHERE w.word <> ''
    ) t
   GROUP BY t.id
) x ON x.id = s.id
SET s.code = CONCAT('VEN-', IF(x.letters IS NULL OR x.letters = '', '', CONCAT(x.letters, '-')), LPAD(s.id, 5, '0'));

ALTER TABLE suppliers
  MODIFY code VARCHAR(40) NOT NULL,
  ADD UNIQUE KEY uq_supplier_code (code);
