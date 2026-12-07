CREATE TABLE workboard_company_map (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  document_json TEXT NOT NULL CHECK (json_valid(document_json))
);

CREATE TABLE workboard_company_observations (
  kst_date TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('am', 'pm')),
  captured_at TEXT NOT NULL,
  works_json TEXT NOT NULL CHECK (json_valid(works_json)),
  PRIMARY KEY (kst_date, phase)
);
