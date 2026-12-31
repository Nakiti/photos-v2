import nodemailer, { type Transporter } from 'nodemailer';
import { createLogger } from './logger.js';

const log = createLogger('email');

const REQUIRED_VARS = ['EMAIL_SMTP_HOST', 'EMAIL_SMTP_USER', 'EMAIL_SMTP_PASS', 'EMAIL_FROM'];

/**
 * Reports missing email settings. Called at startup. Password reset emails can't
 * be delivered without them, but the rest of the API still works, so it only logs.
 */
export function checkEmailConfig(): void {
	const missing = REQUIRED_VARS.filter((key) => !process.env[key]);
	if (missing.length === 0) return;
	const message = 'email is not fully configured — password reset emails may not be delivered';
	if (process.env['NODE_ENV'] === 'production') {
		log.error({ missing }, message);
	} else {
		log.warn({ missing }, message);
	}
}

let transporter: Transporter | undefined;

function getTransporter(): Transporter {
	if (transporter) return transporter;

	const host = process.env['EMAIL_SMTP_HOST'];
	if (!host) {
		throw Object.assign(new Error('EMAIL_SMTP_HOST is not set'), { code: 'EMAIL_NOT_CONFIGURED' });
	}
	const user = process.env['EMAIL_SMTP_USER'];
	transporter = nodemailer.createTransport({
		host,
		port: parseInt(process.env['EMAIL_SMTP_PORT'] || '587'),
		secure: process.env['EMAIL_SMTP_SECURE'] === 'true',
		// Local mail catchers and some relays take no credentials
		...(user ? { auth: { user, pass: process.env['EMAIL_SMTP_PASS'] || '' } } : {}),
	});
	return transporter;
}

export async function sendPasswordResetEmail(to: string, code: string): Promise<void> {
	await getTransporter().sendMail({
		from: process.env['EMAIL_FROM'] || 'Focal <noreply@focal.app>',
		to,
		subject: 'Your Focal password reset code',
		text: [
			`Your password reset code is: ${code}`,
			'',
			'This code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.',
		].join('\n'),
		html: `
			<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px 24px">
				<h2 style="margin:0 0 8px;font-size:22px;color:#111">Reset your password</h2>
				<p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.5">
					Use the code below to reset your Focal password. It expires in <strong>10 minutes</strong>.
				</p>
				<div style="background:#f5f5f5;border-radius:12px;padding:20px 24px;text-align:center;margin-bottom:24px">
					<span style="font-size:36px;font-weight:700;letter-spacing:12px;color:#111">${code}</span>
				</div>
				<p style="margin:0;color:#999;font-size:13px;line-height:1.5">
					If you did not request a password reset, you can safely ignore this email.
				</p>
			</div>
		`,
	});
}
