import express from "express";
import cors from "cors";
import fetch from "node-fetch";
import pkg from "pg";
import dotenv from "dotenv";

dotenv.config();
const { Pool } = pkg;

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

/* ------------------ HELPERS ------------------ */
const notify = async (user_id, message, type) => {
  await pool.query(
    "INSERT INTO notifications (user_id, message, type) VALUES ($1,$2,$3)",
    [user_id, message, type]
  );
};

/* ------------------ AUTH ------------------ */

// Check user exists
app.post("/api/check-user", async (req, res) => {
  const { phone } = req.body;
  const user = await pool.query("SELECT id FROM users WHERE phone=$1", [phone]);
  res.json({ exists: user.rowCount > 0 });
});

// Register
app.post("/api/register", async (req, res) => {
  const { phone, pin } = req.body;
  if (pin.length !== 6) return res.status(400).json({ error: "Invalid PIN" });

  const exists = await pool.query("SELECT id FROM users WHERE phone=$1", [phone]);
  if (exists.rowCount > 0)
    return res.status(400).json({ error: "User exists" });

  const user = await pool.query(
    "INSERT INTO users (phone, pin) VALUES ($1,$2) RETURNING id",
    [phone, pin]
  );

  await notify(user.rows[0].id, "Account created successfully", "success");
  res.json({ success: true });
});

// Login
app.post("/api/login", async (req, res) => {
  const { phone, pin } = req.body;
  const user = await pool.query(
    "SELECT id FROM users WHERE phone=$1 AND pin=$2",
    [phone, pin]
  );
  if (user.rowCount === 0)
    return res.status(401).json({ error: "Invalid credentials" });

  res.json({ success: true });
});

/* ------------------ WALLET ------------------ */

// Get balance + transactions
app.post("/api/wallet", async (req, res) => {
  const { phone, pin } = req.body;
  const user = await pool.query(
    "SELECT * FROM users WHERE phone=$1 AND pin=$2",
    [phone, pin]
  );
  if (user.rowCount === 0) return res.status(401).json({ error: "Unauthorized" });

  const tx = await pool.query(
    "SELECT * FROM transactions WHERE user_id=$1 ORDER BY created_at DESC",
    [user.rows[0].id]
  );

  res.json({
    balance: user.rows[0].balance,
    transactions: tx.rows
  });
});

/* ------------------ DEPOSIT ------------------ */
app.post("/api/deposit", async (req, res) => {
  const { phone, pin, amount } = req.body;

  const user = await pool.query(
    "SELECT * FROM users WHERE phone=$1 AND pin=$2",
    [phone, pin]
  );
  if (user.rowCount === 0)
    return res.status(401).json({ error: "Invalid PIN" });

  const swift = await fetch(`${process.env.SWIFT_BASE_URL}/v3/wallet/`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SWIFT_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      action: "deposit",
      wallet_type: "payments",
      phone_number: phone,
      amount
    })
  });

  const data = await swift.json();

  await pool.query(
    `INSERT INTO transactions 
     (user_id, type, amount, status, reference) 
     VALUES ($1,'deposit',$2,'pending',$3)`,
    [user.rows[0].id, amount, data.data?.reference_number]
  );

  await notify(user.rows[0].id, "Deposit initiated", "pending");
  res.json(data);
});

/* ------------------ WITHDRAW ------------------ */
app.post("/api/withdraw", async (req, res) => {
  const { phone, pin, amount } = req.body;

  const user = await pool.query(
    "SELECT * FROM users WHERE phone=$1 AND pin=$2",
    [phone, pin]
  );
  if (user.rowCount === 0)
    return res.status(401).json({ error: "Invalid PIN" });

  if (user.rows[0].balance < amount)
    return res.status(400).json({ error: "Insufficient balance" });

  await pool.query(
    "UPDATE users SET balance=balance-$1 WHERE id=$2",
    [amount, user.rows[0].id]
  );

  await pool.query(
    `INSERT INTO transactions 
     (user_id, type, amount, status) 
     VALUES ($1,'withdraw',$2,'completed')`,
    [user.rows[0].id, amount]
  );

  await notify(user.rows[0].id, "Withdrawal successful", "success");
  res.json({ success: true });
});

app.listen(process.env.PORT || 3000);
