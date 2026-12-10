const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('./db');
const { provisionTenantSchema } = require('./tenantService');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret_key';

// Health-check route
app.get('/', (req, res) => {
  res.json({ message: 'Multi-Tenant SaaS Inventory API is running!' });
});

// --- 1. TENANT REGISTRATION (Creates public record + isolated schema) ---
app.post('/api/register', async (req, res) => {
  const { companyName, email, password } = req.body;
  if (!companyName || !email || !password) {
    return res.status(400).json({ error: 'companyName, email, and password are required' });
  }

  const schemaName = 'tenant_' + companyName.toLowerCase().replace(/[^a-z0-9]/g, '_');

  try {
    await provisionTenantSchema(schemaName);

    const tenantRes = await pool.query(
      'INSERT INTO public.tenants (company_name, schema_name) VALUES ($1, $2) RETURNING id',
      [companyName, schemaName]
    );
    const tenantId = tenantRes.rows[0].id;
    const hashedPassword = await bcrypt.hash(password, 10);

    const userRes = await pool.query(
      'INSERT INTO public.users (tenant_id, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, email, hashedPassword]
    );

    const token = jwt.sign({ userId: userRes.rows[0].id, schemaName }, JWT_SECRET, { expiresIn: '1d' });
    res.status(201).json({ message: 'Business registered', schemaName, token });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- 2. LOGIN ---
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const result = await pool.query(
      `SELECT u.id, u.password_hash, t.schema_name 
       FROM public.users u 
       JOIN public.tenants t ON u.tenant_id = t.id 
       WHERE u.email = $1`,
      [email]
    );

    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ userId: user.id, schemaName: user.schema_name }, JWT_SECRET, { expiresIn: '1d' });
    res.json({ token, schemaName: user.schema_name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- 3. TENANT ISOLATION MIDDLEWARE ---
async function tenantScope(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Missing token' });

  try {
    const decoded = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
    const { schemaName } = decoded;

    if (!/^tenant_[a-z0-9_]+$/.test(schemaName)) {
      return res.status(403).json({ error: 'Invalid tenant schema' });
    }

    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path TO ${schemaName}, public`);
    req.db = client;

    res.on('finish', async () => {
      try {
        await (res.statusCode < 400 ? client.query('COMMIT') : client.query('ROLLBACK'));
      } finally {
        client.release();
      }
    });
    next();
  } catch (err) {
    res.status(401).json({ error: 'Unauthorized or invalid token' });
  }
}

// --- 4. ISOLATED INVENTORY ENDPOINTS ---
app.get('/api/products', tenantScope, async (req, res) => {
  try {
    const result = await req.db.query('SELECT * FROM products ORDER BY id DESC');
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products', tenantScope, async (req, res) => {
  const { sku, name, quantity, reorder_level } = req.body;
  try {
    const result = await req.db.query(
      'INSERT INTO products (sku, name, quantity, reorder_level) VALUES ($1, $2, $3, $4) RETURNING *',
      [sku, name, quantity || 0, reorder_level || 10]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log('Server running at http://localhost:' + PORT);
});
