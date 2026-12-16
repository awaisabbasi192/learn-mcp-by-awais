# Step 05 notes: relational databases

**Live server:** https://learn-mcp-step-05.awaisabbaxi08.workers.dev/mcp

- Worker: `learn-mcp-step-05` (Step 4 stays live at `learn-mcp-step-04`).
- Sign-in: its own D1 database, `learn-mcp-step-05-auth`.
- Business data: Neon Postgres, branch `step-05`. A separate `step-05-dev` branch is used for local development.

## What the server does now

| Tool | What it does |
|---|---|
| `describe_schema` | Shows the tables, columns, keys and links of the sales database |
| `answer_business_question` | Answers one of 10 fixed questions (monthly revenue, best customers, price changes…) |
| `compare_designs` | Puts the old flat spreadsheet next to the normalized tables, and names the anomalies |
| `list_company_members` | Kept from Step 4 |

- All four tools are read-only, and the model never writes SQL: it picks a question from an enum.
- Each question is fixed, parameterized SQL that always filters on `org_id = $1`.
- `$1` comes from the verified token, never from the model.

## From a spreadsheet to 3NF

Migrations `db/migrations/001…004` run in order. Each one runs once, inside a transaction, and is recorded in `schema_migrations`.

| Stage | Tables | Rows | What changed |
|---|---|---|---|
| Flat (001) | `staging.flat_sales` | 243 | One row per order, everything typed as text. Some cells hold lists ("Oil; Sugar") |
| **1NF** (002) | `staging.sales_1nf` | 290 lines | One value per cell: the lists are split into separate lines, with typed columns and a key |
| **2NF** (003) | orders, products, order lines | 136 / 15 / 290 | Facts that depend on only part of the key (order date, product category) moved to their own tables |
| **3NF** (004) | customers, categories, products, orders, order_items | 10 / 5 / 15 / 136 / 290 | Facts that depend on a non-key column (customer city depends on customer, not on the order) moved out |

### The three anomalies, shown on the real data

I measured these on Neon, branch `step-05`, company `demo-company`. The test inserts were rolled back.

- **Update anomaly:** in the spreadsheet, Karachi Foods has **21 rows saying Karachi and 14 saying Lahore**, because the city was typed again on every row. The `customers` table stores it once.
  - The same problem with categories: "Grocery" appears **64** times and "Groceries" **15** times. The 3NF database has exactly 5 categories.
- **Insert anomaly:** I tried to add a new product ("Green Tea 250g") to the spreadsheet with no sale yet, and it failed: `null value in column "order_ref" … violates not-null constraint`. A product can't exist there without an order. In 3NF it is just one row in `products`.
- **Delete anomaly:** deleting Gujranwala Goods' orders from the spreadsheet removes **16 rows**, and the customer's name, email and city disappear with them. In 3NF, orders and customers are separate tables.

### The company is in every key

Every primary key starts with `org_id`, and every foreign key includes it, for example `(org_id, customer_id) → customers`. So the database itself refuses an order that points at another company's customer.

### Copy on purpose

`order_items.unit_price` repeats a price that also lives in `products.list_price`, and that's on purpose: it is the price **at the time of sale**. Basmati Rice 5kg sold at 1,800 until June and at 1,950 from July. If old orders looked up today's list price, last year's revenue would change after every price rise.

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "appears in"
    categories ||--o{ products : groups
    customers {
        text org_id PK
        int customer_id PK
        text name
        text email
        text city
    }
    orders {
        text org_id PK
        int order_id PK
        text order_ref UK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        int order_id PK
        int product_id PK
        int quantity
        numeric unit_price
    }
    products {
        text org_id PK
        int product_id PK
        int category_id FK
        text name
        numeric list_price
    }
    categories {
        text org_id PK
        int category_id PK
        text name
    }
```

## Tests

`npm test`: **25 of 25 pass**. The typecheck has 0 errors.

The tests run against a real Postgres (PGlite) started by Vitest, with the same migrations as Neon. They check that:

- every key starts with `org_id` and every foreign key includes it
- all 10 questions return rows, and a raw-SQL "question" is refused
- `compare_designs` reports the anomalies, with real row counts
- the company boundary holds both ways: Bob's company never sees Alice's data
- the database refuses bad data: broken foreign keys, a negative quantity, a duplicate order reference
- the sign-in limit is counted per caller IP (see the fix below)

## Testing in Claude and ChatGPT

| Client | Asked | Result |
|---|---|---|
| Claude (`claude.png`, `claude-schema-*.png`, `claude-questions.png`, `claude-price-changes.png`, `claude-two-cities.png`) | Schema; top customers; monthly revenue; price changes; Karachi Foods' two cities | Used `describe_schema`, `best_customers`, `monthly_revenue`, `price_changes` and `compare_designs`. Revenue was PKR 1,399,820 from 136 orders, and it drew a chart. Rice went from 1,800 to 1,950 |
| ChatGPT (`chatgpt.png`, `chatgpt-schema.png`, `chatgpt-top-products.png`) | Schema; top 5 products; Karachi Foods' two cities | It drew an ER diagram. The top product was Basmati Rice at 447,600. It reported Karachi 21 rows and Lahore 14 rows |

**What I learned from checking the answers:**

- Claude first said Lahore appeared on "at least one row". That was a guess, because `compare_designs` only returned the city names. I changed the tool to return a count for each city ("Karachi (21 rows), Lahore (14 rows)"), and ChatGPT then gave the exact numbers.
- Claude also said December only covered sales "up to today, the 16th", which was its own guess: the data has December orders up to the 28th.
- Lesson: return the facts the model needs, and check its explanations against the data.

## Fix carried over: the sign-in limit was shared by everyone

The live logs showed `Rate limiting could not determine a client IP`. In Step 4 I had put `ipAddress` inside the `rateLimit` options, but Better Auth reads it from `advanced`. As a result, every caller shared one count.

In Step 5 it now lives in `advanced`, and the option objects are typed with `satisfies`, so a misplaced option is now a type error. A test proves that a second IP address is not blocked by the first one's guesses. Step 4's live server still has the old behaviour.

## Reflection

- **What I learned:** in normalization, every fact is stored in only one place. In the messy spreadsheet Karachi Foods ended up with 2 cities, because the same thing was written on many rows.
- **What was hard, and how I got past it:** Claude said "at least one row", but the real number was 14 rows. I checked it myself and learned not to trust an AI answer blindly, and the tool was fixed.
- **What I will learn next on my own:** in Step 6 I will learn Hyperdrive and row-level security, because there the database itself keeps each company's data separate.
