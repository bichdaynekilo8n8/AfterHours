const {get, resolveSetting} = require('./settings');
const {embed} = require('../utils');
const {audit} = require('../db');
const {log} = require('../logger');

const greetings = [
  'Chào mừng bạn đến với After Hours! 🌙',
  'Thêm một người bạn đồng hành trong những đêm học và chơi!',
  'After Hours đã có thêm một thành viên mới! ✨'
];

async function announce(db, member, key, title, description) {
  const guild = member.guild;
  const channelId = get(db, guild.id, key);
  if (!channelId) return;
  try {
    const bot = guild.members.me || await guild.members.fetchMe();
    const channel = await resolveSetting(guild, key, channelId, bot);
    const message = embed(title, description);
    const avatar = member.user?.displayAvatarURL({size: 256});
    if (avatar) message.setThumbnail(avatar);
    await channel.send({embeds: [message], allowedMentions: {parse: []}});
  } catch (error) {
    log('WARN', `Không thể gửi ${key}. Kiểm tra kênh và quyền bot.`, error);
  }
}

function events(db) {
  return {
    async join(member) {
      const guild = member.guild;
      const roleId = get(db, guild.id, 'auto_role');
      if (roleId) {
        try {
          const bot = guild.members.me || await guild.members.fetchMe();
          const role = await resolveSetting(guild, 'auto_role', roleId, bot);
          if (member.id === bot.id || member.id === guild.ownerId || member.manageable === false) {
            log('WARN', 'Auto Role không thể quản lý thành viên này.');
          } else {
            await member.roles.add(role, 'After Hours Auto Role');
          }
        } catch (error) {
          log('WARN', 'Auto Role thất bại. Kiểm tra role và quyền Manage Roles.', error);
        }
      }

      const greeting = greetings[Math.floor(Math.random() * greetings.length)];
      await announce(db, member, 'welcome_channel', '🌙 Chào mừng đến After Hours',
        `Xin chào <@${member.id}>! ${greeting}\nBạn là thành viên thứ **${guild.memberCount}**.`);
      audit(db, guild.id, member.id, 'member.join');
    },
    async leave(member) {
      await announce(db, member, 'goodbye_channel', '👋 Tạm biệt',
        `**${member.user?.username || member.id}** vừa rời After Hours. Hẹn gặp lại!`);
      audit(db, member.guild.id, member.id, 'member.leave');
    }
  };
}

module.exports = {events};
