const express = require('express');
const app = express();
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ message: 'Multi-Tenant SaaS Inventory API is running!' });
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log('Server running at http://localhost:' + PORT);
});
