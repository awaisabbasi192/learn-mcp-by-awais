-- 004: THIRD NORMAL FORM (3NF): no non-key column depends on another non-key column.
--
-- What breaks 3NF in the 2NF tables:
--   - staging.orders_2nf: customer_name and customer_city depend on customer_email, which is not
--     the key (order_ref is). Facts about the CUSTOMER are repeated on every order, which is how
--     Karachi Foods ended up with two cities. They move to customers, stored once.
--   - staging.products_2nf: category_name is a repeated text value, which let "Grocery" and
--     "Groceries" both exist. Categories get their own table, and products point to one by key.
--
-- The result is the design the tools answer from, in the public schema:
--   categories ─< products ─< order_items >─ orders >─ customers
--
-- The company is in EVERY key (book lesson 19.7): each primary key starts with org_id, and each
-- foreign key includes it, so a row can never point at another company's row.
--
-- Two choices a person should confirm in a client project:
--   - a customer's city is the city on most of their orders (the flat file had two for one customer)
--   - a product's list_price is the price on its most recent sale
-- And one COPY ON PURPOSE: order_items.unit_price keeps the price at the time of sale. It repeats
-- products.list_price, which breaks 3NF deliberately: when the catalog price changes, old sales
-- must keep the price they were sold at.

CREATE TABLE categories (
	org_id      text    NOT NULL,
	category_id integer NOT NULL,
	name        text    NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE products (
	org_id      text          NOT NULL,
	product_id  integer       NOT NULL,
	category_id integer       NOT NULL,
	name        text          NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
	list_price  numeric(10,2) NOT NULL CHECK (list_price > 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
	org_id      text    NOT NULL,
	customer_id integer NOT NULL,
	name        text    NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
	email       text    NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
	city        text    NOT NULL CHECK (length(city) BETWEEN 1 AND 60),
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE orders (
	org_id      text    NOT NULL,
	order_id    integer NOT NULL,
	order_ref   text    NOT NULL,
	customer_id integer NOT NULL,
	order_date  date    NOT NULL,
	PRIMARY KEY (org_id, order_id),
	UNIQUE (org_id, order_ref),
	FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
	org_id     text          NOT NULL,
	order_id   integer       NOT NULL,
	product_id integer       NOT NULL,
	quantity   integer       NOT NULL CHECK (quantity > 0),
	unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),  -- the copy on purpose (see above)
	PRIMARY KEY (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- The tools look rows up by company first, then by these columns.
CREATE INDEX orders_by_customer ON orders (org_id, customer_id);
CREATE INDEX orders_by_date ON orders (org_id, order_date);
CREATE INDEX order_items_by_product ON order_items (org_id, product_id);

-- Load the data. IDs are numbered per company (1, 2, 3...), which is safe because the company is
-- part of every key.
INSERT INTO categories (org_id, category_id, name)
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY category_name), category_name
FROM (SELECT DISTINCT org_id, category_name FROM staging.products_2nf) AS c;

INSERT INTO products (org_id, product_id, category_id, name, list_price)
SELECT p.org_id,
       row_number() OVER (PARTITION BY p.org_id ORDER BY p.product_name),
       c.category_id,
       p.product_name,
       latest.unit_price
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.category_name
JOIN LATERAL (
	SELECT l.unit_price
	FROM staging.order_lines_2nf AS l
	JOIN staging.orders_2nf AS o ON o.org_id = l.org_id AND o.order_ref = l.order_ref
	WHERE l.org_id = p.org_id AND l.product_name = p.product_name
	ORDER BY o.order_date DESC, o.order_ref DESC
	LIMIT 1
) AS latest ON true;

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT org_id,
       row_number() OVER (PARTITION BY org_id ORDER BY customer_email),
       mode() WITHIN GROUP (ORDER BY customer_name),
       customer_email,
       mode() WITHIN GROUP (ORDER BY customer_city)
FROM staging.orders_2nf
GROUP BY org_id, customer_email;

INSERT INTO orders (org_id, order_id, order_ref, customer_id, order_date)
SELECT o.org_id,
       row_number() OVER (PARTITION BY o.org_id ORDER BY o.order_date, o.order_ref),
       o.order_ref,
       c.customer_id,
       o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf AS l
JOIN orders AS o ON o.org_id = l.org_id AND o.order_ref = l.order_ref
JOIN products AS p ON p.org_id = l.org_id AND p.name = l.product_name;
