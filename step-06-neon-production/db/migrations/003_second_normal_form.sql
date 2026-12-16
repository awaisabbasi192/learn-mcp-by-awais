-- 003: SECOND NORMAL FORM (2NF): every non-key column depends on the WHOLE key.
--
-- The 1NF table's key is (org_id, order_ref, product_name). What breaks 2NF there:
--   - order_date, customer_name, customer_email, customer_city depend only on order_ref
--     (part of the key): they are facts about the ORDER, repeated on each of its lines.
--   - category_name depends only on product_name (part of the key): a fact about the PRODUCT.
--   - quantity and unit_price depend on the whole key (this product on this order), so they stay.
-- The fix: split into orders, products and order lines.
--
-- Splitting shows a conflict the flat file hid: some products were typed with category "Grocery"
-- on some rows and "Groceries" on others. A product has ONE category, so we keep the spelling used
-- most often (mode). In a client project, a person confirms choices like this.

CREATE TABLE staging.orders_2nf (
	org_id         text NOT NULL,
	order_ref      text NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	PRIMARY KEY (org_id, order_ref)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

CREATE TABLE staging.products_2nf (
	org_id        text NOT NULL,
	product_name  text NOT NULL,
	category_name text NOT NULL,
	PRIMARY KEY (org_id, product_name)
);

INSERT INTO staging.products_2nf
SELECT org_id, product_name, mode() WITHIN GROUP (ORDER BY category_name)
FROM staging.sales_1nf
GROUP BY org_id, product_name;

CREATE TABLE staging.order_lines_2nf (
	org_id       text          NOT NULL,
	order_ref    text          NOT NULL,
	product_name text          NOT NULL,
	quantity     integer       NOT NULL CHECK (quantity > 0),
	unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_ref, product_name),
	FOREIGN KEY (org_id, order_ref) REFERENCES staging.orders_2nf (org_id, order_ref),
	FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_ref, product_name, quantity, unit_price
FROM staging.sales_1nf;
