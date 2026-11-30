CREATE TABLE todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0
);

INSERT INTO todos (title, done) VALUES 
    ('Write the framework', 1),
    ('Run it on Workers', 1),
    ('Read todos from D1', 0);