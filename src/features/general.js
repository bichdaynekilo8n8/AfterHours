const {PermissionFlagsBits,ChannelType,ActionRowBuilder,StringSelectMenuBuilder} = require('discord.js');
const {embed,ephemeral,formatDuration}=require('../utils');
const {commands}=require('../command-definitions');
const GROUPS={
 'general':['ping','help','serverinfo','avatar'],
 'management':['config','ticket','ticketpanel','close','botchat'],
 'moderation':['ban','unban','kick','mute','unmute','warn','warnings','unwarn','clear','slowmode','lock','unlock','nick','modlog'],
 'voice':['voice'],
 'music':['play','pause','resume','skip','stop','queue','nowplaying','loop','shuffle','volume','leave','musicstatus'],
 'ai':['ask']
};
const LABELS={general:'🌙 Tổng quan',management:'⚙️ Cấu hình',moderation:'🛡️ Kiểm duyệt',voice:'🔊 Voice',music:'🎶 Âm nhạc',ai:'✨ AI'};
const RESTRICTED={
 config:PermissionFlagsBits.ManageGuild,ticketpanel:PermissionFlagsBits.ManageGuild,
 ban:PermissionFlagsBits.BanMembers,unban:PermissionFlagsBits.BanMembers,
 kick:PermissionFlagsBits.KickMembers,mute:PermissionFlagsBits.ModerateMembers,
 unmute:PermissionFlagsBits.ModerateMembers,warn:PermissionFlagsBits.ModerateMembers,
 unwarn:PermissionFlagsBits.ModerateMembers,modlog:PermissionFlagsBits.ModerateMembers,
 clear:PermissionFlagsBits.ManageMessages,slowmode:PermissionFlagsBits.ManageChannels,
 lock:PermissionFlagsBits.ManageChannels,unlock:PermissionFlagsBits.ManageChannels,
 nick:PermissionFlagsBits.ManageNicknames
};
function helpEmbed(group,permissions) {
 if(!Object.hasOwn(GROUPS,group))group='general';
 const all=commands.map(c=>c.toJSON());const names=GROUPS[group];
 const lines=names.filter(n=>!RESTRICTED[n]||permissions?.has(RESTRICTED[n]))
  .map(n=>{const c=all.find(x=>x.name===n);return n==='botchat'?'**/botchat** — say, reply, embed, edit, delete, dm. Dành cho chủ server, Administrator và vai trò được cấp quyền Bot Chat.':`**/${n}** — ${c?.description||''}`});
 return embed(`🌙 After Hours • ${LABELS[group]}`,lines.join('\n')||'Bạn chưa có lệnh nào trong nhóm này.').setFooter({text:'Chọn nhóm lệnh trong menu bên dưới'});
}
function helpMenu(){return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('help:select').setPlaceholder('Chọn nhóm chức năng').addOptions(Object.entries(LABELS).map(([value,label])=>({value,label}))))];}
async function handle(interaction){
 switch(interaction.commandName){
 case 'ping': {const latency=Math.max(0,Date.now()-interaction.createdTimestamp);return interaction.reply({embeds:[embed('🏓 Pong!',`Bot đang hoạt động.\nPhản hồi: **${latency} ms**\nWebSocket: **${Math.round(interaction.client.ws.ping)} ms**\nUptime: ${formatDuration(process.uptime())}`)],flags:64});}
 case 'help': return interaction.reply({embeds:[helpEmbed('general',interaction.memberPermissions)],components:helpMenu(),flags:64});
 case 'serverinfo': {
  const guild=interaction.guild;if(!guild)return interaction.reply(ephemeral('Chỉ sử dụng trong server.'));
  const owner=await guild.fetchOwner().catch(()=>null);
  const channels=await guild.channels.fetch().catch(()=>guild.channels.cache);
  const all=[...channels.values()].filter(Boolean);const text=all.filter(c=>c.type===ChannelType.GuildText).length;const voice=all.filter(c=>c.type===ChannelType.GuildVoice).length;
  const info=embed(`🌌 ${guild.name}`,`**ID:** ${guild.id}\n**Chủ server:** ${owner?`<@${owner.id}>`:'Không xác định'}\n**Thành lập:** <t:${Math.floor(guild.createdTimestamp/1000)}:D>\n**Thành viên:** ${guild.memberCount}\n**Kênh text / voice:** ${text} / ${voice}\n**Số role:** ${guild.roles.cache.size}`);
  if(guild.iconURL())info.setThumbnail(guild.iconURL({size:512}));return interaction.reply({embeds:[info]});}
 case 'avatar': {const u=interaction.options.getUser('user')||interaction.user;const url=u.displayAvatarURL({extension:'png',size:1024});return interaction.reply({embeds:[embed(`🖼️ Avatar • ${u.username}`,`[Xem ảnh gốc](${url})`).setImage(url)]});}
 }
}
async function handleSelect(interaction){if(interaction.customId!=='help:select')return false;await interaction.update({embeds:[helpEmbed(interaction.values[0],interaction.memberPermissions)],components:helpMenu()});return true;}
module.exports={handle,handleSelect};
