ALTER TABLE ct_issues ADD COLUMN tutorial INTEGER CHECK (tutorial IN (0, 1));
