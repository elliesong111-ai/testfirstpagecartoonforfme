const nodemailer = require('nodemailer');

// Configure your SMTP transport here.
// For testing, uses Ethereal (fake SMTP). In production, replace with real credentials.
let transporter = null;

async function getTransporter() {
  if (transporter) return transporter;

  // Auto-create a test account at Ethereal for development
  const testAccount = await nodemailer.createTestAccount();
  transporter = nodemailer.createTransport({
    host: 'smtp.ethereal.email',
    port: 587,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass,
    },
  });
  console.log('[notify] Using Ethereal test email. Preview at: https://ethereal.email');
  return transporter;
}

/**
 * Send assignment notification to a teacher.
 * @param {Object} opts
 * @param {string} opts.teacherName
 * @param {string} opts.teacherEmail
 * @param {string} opts.activityName
 * @param {string} opts.day
 * @param {string} opts.timeSlot
 * @param {string} opts.weekStart
 * @param {string} opts.confirmUrl  - URL for teacher to confirm
 */
async function sendAssignmentNotification(opts) {
  const transport = await getTransporter();

  const info = await transport.sendMail({
    from: '"排班系统" <scheduler@school.example>',
    to: `${opts.teacherName} <${opts.teacherEmail}>`,
    subject: `[排班确认] ${opts.weekStart} 周 — ${opts.activityName}`,
    text: `
${opts.teacherName} 老师，您好！

您已被排到以下活动，请点击链接确认：

  活动：${opts.activityName}
  日期：${opts.weekStart} 周 ${opts.day}
  时间：${opts.timeSlot}

确认链接：${opts.confirmUrl}

如有疑问请联系管理员。

— 排班系统
    `.trim(),
    html: `
<p>${opts.teacherName} 老师，您好！</p>
<p>您已被排到以下活动，请点击链接确认：</p>
<table style="border-collapse:collapse;margin:16px 0">
  <tr><td style="padding:4px 12px 4px 0;color:#666">活动</td><td><strong>${opts.activityName}</strong></td></tr>
  <tr><td style="padding:4px 12px 4px 0;color:#666">日期</td><td>${opts.weekStart} 周 ${opts.day}</td></tr>
  <tr><td style="padding:4px 12px 4px 0;color:#666">时间</td><td>${opts.timeSlot}</td></tr>
</table>
<p><a href="${opts.confirmUrl}" style="background:#4f46e5;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none">确认参与</a></p>
<p style="color:#999;font-size:12px">如有疑问请联系管理员。</p>
    `,
  });

  const previewUrl = nodemailer.getTestMessageUrl(info);
  console.log(`[notify] Email sent to ${opts.teacherEmail} — preview: ${previewUrl}`);
  return { messageId: info.messageId, previewUrl };
}

module.exports = { sendAssignmentNotification };
