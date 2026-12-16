-- What each text of the board means, as numbers from a local model, for the search by meaning. They are made again
-- from the text whenever the model or the text changes, and no copy carries them: a moved board makes its own.
CREATE TABLE vectors (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('task', 'project', 'page')),
  entity_id TEXT NOT NULL,
  -- The model, its file and its version: another one means another vector.
  model TEXT NOT NULL,
  -- Of the model and the text it was made from.
  hash TEXT NOT NULL,
  -- Float32, little-endian, of length 1.
  vector BLOB NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
) STRICT, WITHOUT ROWID;
