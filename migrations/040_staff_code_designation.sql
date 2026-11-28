-- Staff get a designation (Baker, Supervisor, ...) and an employee code generated automatically when they are added:
--   EMP-<first letter of each word of the name>-<running number>, e.g. Abdul Rahman = EMP-AR-00003.
-- The same rule as vendor and customer codes (see 034 and src/common/code.util.ts): a single-word name uses its first
-- two letters, at most four letters are used, and the number is the staff member's own row id. Staff who already exist
-- are numbered in the order they were added. Their designation is blank until someone fills it in.
ALTER TABLE staff
  ADD COLUMN code VARCHAR(40) NULL AFTER id,
  ADD COLUMN designation VARCHAR(80) NULL AFTER name;

UPDATE staff s
LEFT JOIN (
  SELECT t.id,
         CASE WHEN COUNT(*) = 1 THEN UPPER(LEFT(MAX(t.word), 2))
              ELSE UPPER(LEFT(GROUP_CONCAT(LEFT(t.word, 1) ORDER BY t.ord SEPARATOR ''), 4)) END AS letters
    FROM (
      SELECT s2.id, w.ord, w.word
        FROM staff s2
        JOIN JSON_TABLE(
               CONCAT('["', REPLACE(TRIM(REGEXP_REPLACE(s2.name, '[^[:alnum:] ]', '')), ' ', '","'), '"]'),
               '$[*]' COLUMNS (ord FOR ORDINALITY, word VARCHAR(150) PATH '$')
             ) w
       WHERE w.word <> ''
    ) t
   GROUP BY t.id
) x ON x.id = s.id
SET s.code = CONCAT('EMP-', IF(x.letters IS NULL OR x.letters = '', '', CONCAT(x.letters, '-')), LPAD(s.id, 5, '0'));

ALTER TABLE staff
  MODIFY code VARCHAR(40) NOT NULL,
  ADD UNIQUE KEY uq_staff_code (code);
