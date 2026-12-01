const express = require('express');
const router = express.Router();

// Placeholder routes for Day 1 auth implementation
router.get('/status', (req, res) => {
  res.json({ module: 'auth', ready: true });
});

module.exports = router;
