import express from 'express';
import { getJob, listJobs } from './jobs.js';

const router = express.Router();

// GET /api/jobs?active=1
router.get('/', (req, res) => {
  res.json(listJobs({ active: req.query.active === '1' || req.query.active === 'true' }));
});

// GET /api/jobs/:id
router.get('/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

export default router;