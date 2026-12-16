-- Step 8: search by meaning with pgvector.
--
--   policy_documents  one row per sales policy (discounts, returns, credit terms...) per company
--   policy_passages   one row per RULE of a policy, with its embedding: what a search returns and cites
--   products          + a plain description of each product, and its embedding
--
-- An embedding is the list of numbers a model (here bge-m3, on Workers AI) makes from a text, so
-- that texts with similar meaning get similar numbers. vector(1024) must match the model exactly:
-- bge-m3 gives 1,024 numbers. The company (org_id) is the first column of every key, and row-level
-- security is forced on the new tables exactly as in step 6, so a search can only ever reach the
-- signed-in company's passages. This file runs on every tenant database (npm run db:migrate:all).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
	org_id       text NOT NULL,
	document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9-]{1,40}$'),
	title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
	updated_at   timestamptz NOT NULL DEFAULT now(),
	updated_by   text NOT NULL,
	PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
	org_id       text NOT NULL,
	document_id  text NOT NULL,
	line         int  NOT NULL CHECK (line >= 1),
	content      text NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
	embedding    vector(1024) NOT NULL,
	PRIMARY KEY (org_id, document_id, line),
	-- A passage belongs to a document of the SAME company: the company is part of the reference.
	FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Product descriptions: one plain sentence each, for "find me something for..." searches.
-- The embedding is filled in by npm run embed (it needs the model, which SQL can't call).
ALTER TABLE products ADD COLUMN description text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

UPDATE products SET description = d.description
FROM (VALUES
	('Basmati Rice 5kg',       'Long-grain aged basmati rice in a 5 kg bag, for biryani, pulao and everyday family meals.'),
	('Biscuits Family Pack',   'A large pack of sweet tea biscuits to share with family or serve to guests with chai.'),
	('Black Tea 500g',         'Strong loose black tea leaves for brewing doodh patti and morning chai.'),
	('Cooking Oil 1L',         'One litre of refined vegetable oil for frying, sauteing and everyday cooking.'),
	('Dish Soap 750ml',        'Liquid dishwashing soap that cuts grease on plates, pots and pans.'),
	('Hand Soap 3-pack',       'Three bars of gentle hand soap for washing hands at home or in the office.'),
	('Laundry Powder 2kg',     'Washing powder for machine and hand washing that removes stains from clothes.'),
	('Mango Juice 1L',         'Sweet mango fruit drink in a one litre carton, served chilled in summer.'),
	('Mineral Water 12-pack',  'Twelve bottles of clean drinking water for homes, offices and travel.'),
	('Potato Chips 150g',      'Crispy salted potato crisps, a crunchy snack for parties and lunch boxes.'),
	('Shampoo 400ml',          'Hair shampoo that cleans and softens hair, in a 400 ml bottle.'),
	('Sugar 2kg',              'White granulated sugar for sweetening tea and baking cakes and desserts.'),
	('Tissue Box',             'A box of soft facial tissues for wiping hands and faces, at home or in the car.'),
	('Toothpaste 150g',        'Fluoride toothpaste that protects teeth from cavities and freshens breath.'),
	('Wheat Flour 10kg',       'Whole wheat atta in a 10 kg bag for making roti, chapati and paratha.')
) AS d(name, description)
WHERE products.name = d.name;

-- Indexes for nearest-neighbour search by cosine distance (the <=> operator). HNSW is an
-- approximate index: fast on large tables, but at a few dozen rows Postgres reads the whole
-- table instead, which is exact and just as quick. EXPLAIN shows which one it chose.
CREATE INDEX policy_passages_embedding_idx ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_idx ON products USING hnsw (description_embedding vector_cosine_ops);

-- The same guard as every business table (migration 006): forced, for every role, reads and writes.
DO $$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY['policy_documents', 'policy_passages'] LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
		EXECUTE format(
			'CREATE POLICY company_rows ON %s
			   USING      (org_id = current_setting(''app.tenant_id'', true))
			   WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			t
		);
	END LOOP;
END
$$;

-- The Worker reads policies, and add_policy_document replaces a document (delete, then insert).
GRANT SELECT, INSERT, DELETE ON policy_documents, policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, CURRENT_USER;
