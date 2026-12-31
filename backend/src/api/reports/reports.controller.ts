import type { Request, Response } from 'express';
import { z } from 'zod';
import * as reportsService from './reports.service.js';
import { createReportSchema } from './reports.validation.js';
import { createLogger } from '../../../libs/logger.js';

const log = createLogger('reports');

/**
 * POST /api/v1/reports
 * Report a photo, user or gallery. 201 for a new report, 200 if the caller
 * already has an open report on the same target.
 */
export async function createReport(req: Request, res: Response) {
  const reporterId = (req as any).user?.id as string | undefined;
  if (!reporterId) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const parsed = createReportSchema.parse({ body: req.body });
    const { report, created } = await reportsService.createReport(reporterId, parsed.body);
    return res.status(created ? 201 : 200).json(report);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ message: 'Validation failed', errors: error.flatten().fieldErrors });
    }
    if (error instanceof reportsService.ReportError) {
      return res.status(error.status).json({ message: error.message });
    }
    log.error({ err: error, reporterId }, 'create report failed');
    return res.status(500).json({ message: 'Failed to create report' });
  }
}
