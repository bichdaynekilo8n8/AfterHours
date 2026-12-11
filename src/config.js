const path = require('node:path');
const {isIP} = require('node:net');
const {ApplicationFlags} = require('discord.js');
const {isSnowflake} = require('./utils');

const dotenv = require('dotenv').config({quiet: true, path: process.env.DOTENV_CONFIG_PATH || '.env'});
const TICKET_CONTENT_REQUIRED = 'Bật Message Content Intent trong Discord Developer Portal rồi khởi động lại bot để lưu nội dung ticket.';

function hasMessageContent(client) {
  // Transcript reads messages through REST. These flags represent Portal access.
  return Boolean(client?.application?.flags?.any([
    ApplicationFlags.GatewayMessageContent,
    ApplicationFlags.GatewayMessageContentLimited
  ]));
}

function validEndpoint(value, secureOnly = false) {
  try {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return !url.username && !url.password && !url.hash &&
      (url.protocol === 'https:' || (!secureOnly && url.protocol === 'http:' && loopback));
  } catch {
    return false;
  }
}

function readConfig(source) {
  const env = name => (source[name] || '').trim();
  const errors = [];
  const warnings = [];
  function flag(name, defaultValue = false) {
    const value = env(name).toLowerCase();
    if (!value) return defaultValue;
    if (value === 'true' || value === 'false') return value === 'true';
    warnings.push(`${name} phải là true hoặc false. Đang dùng giá trị mặc định ${defaultValue}.`);
    return defaultValue;
  }

  const token = env('DISCORD_TOKEN').replace(/^(?:Bot|Bearer)\s+/i, '');
  const guildId = env('GUILD_ID');
  const dbFile = env('DB_PATH') || 'data/after-hours.sqlite';
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) errors.push('DISCORD_TOKEN thiếu hoặc sai định dạng.');
  if (!isSnowflake(guildId)) errors.push('GUILD_ID phải là Discord Server ID hợp lệ.');
  if (dbFile.includes('\0')) errors.push('DB_PATH không hợp lệ.');

  const production = env('NODE_ENV') === 'production';
  const dashboardRequested = flag('DASHBOARD_ENABLED');
  const healthEnabled = flag('HEALTH_ENABLED');
  const httpHost = env('HTTP_HOST') || (dashboardRequested ? '0.0.0.0' : '127.0.0.1');
  const portName = env('PORT') ? 'PORT' : 'DASHBOARD_PORT';
  const port = env(portName) || '3000';
  const dashboardPort = Number(port);
  const clientId = env('DISCORD_CLIENT_ID');
  const clientSecret = env('DISCORD_CLIENT_SECRET');
  const redirectUri = env('OAUTH_REDIRECT_URI');
  const secureCookies = production || /^https:\/\//i.test(redirectUri);
  const dashboardIssues = [];
  if (healthEnabled && !isIP(httpHost)) errors.push('HTTP_HOST phải là địa chỉ IPv4 hoặc IPv6.');
  const invalidPort = !/^\d+$/.test(port) || dashboardPort < (production ? 1 : 0) || dashboardPort > 65535;
  if (healthEnabled && invalidPort) errors.push(`${portName} không hợp lệ cho health check.`);
  if (dashboardRequested) {
    if (!isIP(httpHost)) dashboardIssues.push('HTTP_HOST');
    if (invalidPort) dashboardIssues.push(portName);
    if (!isSnowflake(clientId)) dashboardIssues.push('DISCORD_CLIENT_ID');
    if (!clientSecret || /\s/.test(clientSecret)) dashboardIssues.push('DISCORD_CLIENT_SECRET');
    if (!validEndpoint(redirectUri, production) || new URL(redirectUri).pathname !== '/oauth/callback') dashboardIssues.push('OAUTH_REDIRECT_URI');
    if (dashboardIssues.length) warnings.push(`Dashboard tạm tắt. Kiểm tra ${dashboardIssues.join(', ')}.`);
  }

  const aiRequested = flag('AI_ENABLED');
  const aiKey = env('AI_API_KEY');
  const aiModel = env('AI_MODEL');
  const aiUrl = env('AI_API_URL');
  const aiIssues = [];
  if (aiRequested) {
    if (!aiKey || /[\r\n]/.test(aiKey)) aiIssues.push('AI_API_KEY');
    if (!aiModel) aiIssues.push('AI_MODEL');
    if (!validEndpoint(aiUrl)) aiIssues.push('AI_API_URL');
    if (aiIssues.length) warnings.push(`AI tạm tắt. Kiểm tra ${aiIssues.join(', ')}.`);
  }

  const defaults = {};
  for (const key of ['welcome_channel', 'goodbye_channel', 'auto_role', 'ticket_category', 'ticket_staff_role', 'voice_lobby']) {
    const name = `${key.toUpperCase()}_ID`;
    const value = env(name);
    if (value && !isSnowflake(value)) {
      warnings.push(`Bỏ qua ${name} vì không phải Discord ID hợp lệ.`);
      defaults[key] = '';
    } else {
      defaults[key] = value;
    }
  }

  const result = {
    guildId, dbPath: path.resolve(dbFile),
    transcriptDir: path.resolve(env('TRANSCRIPT_DIR') || path.join(path.dirname(dbFile), 'transcripts')),
    errors, warnings,
    dashboardEnabled: dashboardRequested && !dashboardIssues.length, dashboardPort, healthEnabled, httpHost,
    trustLocalProxy: flag('HTTP_TRUST_LOCAL_PROXY'),
    clientId, redirectUri, secureCookies, aiEnabled: aiRequested && !aiIssues.length, aiModel, aiUrl,
    membersIntent: flag('ENABLE_MEMBERS_INTENT'),
    botChatEnabled: flag('BOT_CHAT_ENABLED'),
    botChatGuildIds: [...new Set([guildId, ...env('BOT_CHAT_GUILD_IDS').split(',').map(id => id.trim())].filter(Boolean))],
    musicEnabled: flag('MUSIC_ENABLED', true),
    youtubeExtractor: flag('ENABLE_YOUTUBE_EXTRACTOR', true),
    musicDirectHosts: env('MUSIC_DIRECT_HOSTS').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
    defaults
  };
  const allowedChatGuilds = result.botChatGuildIds.filter(isSnowflake);
  if (allowedChatGuilds.length !== result.botChatGuildIds.length || allowedChatGuilds.length > 10) {
    warnings.push('Bot Chat chỉ nhận tối đa 10 Discord Server ID hợp lệ, gồm GUILD_ID.');
  }
  result.botChatGuildIds = allowedChatGuilds.slice(0, 10);
  return Object.defineProperties(result, {
    token: {value: token},
    clientSecret: {value: clientSecret},
    aiKey: {value: aiKey}
  });
}

const config = readConfig(process.env);
if (dotenv.error && dotenv.error.code !== 'ENOENT') config.warnings.push('Không đọc được file .env. Kiểm tra đường dẫn và quyền truy cập.');
module.exports = Object.assign(config, {readConfig, hasMessageContent, TICKET_CONTENT_REQUIRED});
