-- Customers, stock locations and sales locations get automatic codes too, the same way vendors do (034):
--   PREFIX-<first letter of each word of the name>-<running number>
--     customers        CUS-HSP-00001   (Hotel Sea Pearl)
--     stock locations  STK-KPU-00001   (Kollam Production Unit)
--     sales locations  SLC-KRV-00003   (Kollam Route Van)
-- A single-word name uses its first two letters; at most four letters are used. The number is the row's own
-- id, so it always counts up and can never repeat. Existing rows are numbered in the order they were added.

-- ------------------------------------------------------------------ customers
ALTER TABLE customers ADD COLUMN code VARCHAR(40) NULL AFTER id;

UPDATE customers s
LEFT JOIN (
  SELECT t.id,
         CASE WHEN COUNT(*) = 1 THEN UPPER(LEFT(MAX(t.word), 2))
              ELSE UPPER(LEFT(GROUP_CONCAT(LEFT(t.word, 1) ORDER BY t.ord SEPARATOR ''), 4)) END AS letters
    FROM (
      SELECT s2.id, w.ord, w.word
        FROM customers s2
        JOIN JSON_TABLE(
               CONCAT('["', REPLACE(TRIM(REGEXP_REPLACE(s2.name, '[^[:alnum:] ]', '')), ' ', '","'), '"]'),
               '$[*]' COLUMNS (ord FOR ORDINALITY, word VARCHAR(150) PATH '$')
             ) w
       WHERE w.word <> ''
    ) t
   GROUP BY t.id
) x ON x.id = s.id
SET s.code = CONCAT('CUS-', IF(x.letters IS NULL OR x.letters = '', '', CONCAT(x.letters, '-')), LPAD(s.id, 5, '0'));

ALTER TABLE customers
  MODIFY code VARCHAR(40) NOT NULL,
  ADD UNIQUE KEY uq_customer_code (code);

-- ------------------------------------------------------------------ stock locations
ALTER TABLE delivery_locations ADD COLUMN code VARCHAR(40) NULL AFTER id;

UPDATE delivery_locations s
LEFT JOIN (
  SELECT t.id,
         CASE WHEN COUNT(*) = 1 THEN UPPER(LEFT(MAX(t.word), 2))
              ELSE UPPER(LEFT(GROUP_CONCAT(LEFT(t.word, 1) ORDER BY t.ord SEPARATOR ''), 4)) END AS letters
    FROM (
      SELECT s2.id, w.ord, w.word
        FROM delivery_locations s2
        JOIN JSON_TABLE(
               CONCAT('["', REPLACE(TRIM(REGEXP_REPLACE(s2.name, '[^[:alnum:] ]', '')), ' ', '","'), '"]'),
               '$[*]' COLUMNS (ord FOR ORDINALITY, word VARCHAR(150) PATH '$')
             ) w
       WHERE w.word <> ''
    ) t
   GROUP BY t.id
) x ON x.id = s.id
SET s.code = CONCAT('STK-', IF(x.letters IS NULL OR x.letters = '', '', CONCAT(x.letters, '-')), LPAD(s.id, 5, '0'));

ALTER TABLE delivery_locations
  MODIFY code VARCHAR(40) NOT NULL,
  ADD UNIQUE KEY uq_delivery_location_code (code);

-- ------------------------------------------------------------------ sales locations
ALTER TABLE sales_locations ADD COLUMN code VARCHAR(40) NULL AFTER id;

UPDATE sales_locations s
LEFT JOIN (
  SELECT t.id,
         CASE WHEN COUNT(*) = 1 THEN UPPER(LEFT(MAX(t.word), 2))
              ELSE UPPER(LEFT(GROUP_CONCAT(LEFT(t.word, 1) ORDER BY t.ord SEPARATOR ''), 4)) END AS letters
    FROM (
      SELECT s2.id, w.ord, w.word
        FROM sales_locations s2
        JOIN JSON_TABLE(
               CONCAT('["', REPLACE(TRIM(REGEXP_REPLACE(s2.name, '[^[:alnum:] ]', '')), ' ', '","'), '"]'),
               '$[*]' COLUMNS (ord FOR ORDINALITY, word VARCHAR(150) PATH '$')
             ) w
       WHERE w.word <> ''
    ) t
   GROUP BY t.id
) x ON x.id = s.id
SET s.code = CONCAT('SLC-', IF(x.letters IS NULL OR x.letters = '', '', CONCAT(x.letters, '-')), LPAD(s.id, 5, '0'));

ALTER TABLE sales_locations
  MODIFY code VARCHAR(40) NOT NULL,
  ADD UNIQUE KEY uq_sales_location_code (code);
