const {MessageFlags} = require('discord.js');
const service = require('./message-service');
const {discordFile, ChatError} = require('./botchat-content');

const actions = {
  say: service.sendMessage, reply: service.replyMessage, embed: service.sendEmbed,
  edit: service.editMessage, delete: service.deleteMessage, dm: service.sendDirectMessage
};

async function handle(interaction, db) {
  await interaction.deferReply({flags: MessageFlags.Ephemeral});
  try {
    const options = interaction.options;
    const action = options.getSubcommand();
    if (!Object.hasOwn(actions, action)) throw new ChatError(400, 'Lệnh Bot Chat không hợp lệ.');
    const input = {
      actorId: interaction.user.id, guildId: interaction.guildId,
      channelId: options.getChannel('channel')?.id || interaction.channelId,
      messageId: options.getString('message'), userId: options.getUser('user')?.id,
      content: options.getString('content') ?? undefined, allowMentions: options.getBoolean('mentions') ?? false,
      requestId: `${interaction.createdTimestamp}:${interaction.id}`
    };
    const file = options.getAttachment('file');
    if (file) input.files = [file];
    if (action === 'embed') input.embed = {
      title: options.getString('title'), description: options.getString('description'), color: options.getString('color') ?? undefined,
      footer: options.getString('footer'), url: options.getString('url')
    };
    const result = await actions[action](interaction.client, db, input, discordFile);
    return interaction.editReply({content: `✅ Discord đã xác nhận thao tác. Mã tin nhắn: \`${result.id}\`.`, allowedMentions: {parse: []}});
  } catch (error) {
    return interaction.editReply({content: `⚠️ ${service.discordError(error).message}`, allowedMentions: {parse: []}});
  }
}
module.exports = {handle};
