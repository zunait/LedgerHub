const express = require('express');
const router = express.Router();

router.get('/status', (req, res) => {
  res.json({ module: 'expenses', ready: true });
});

module.exports = router;
