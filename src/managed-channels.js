const {REST, Routes, PermissionOverwrites, RESTJSONErrorCodes} = require('discord.js');

const creators = new WeakMap();

function unknownChannel(error) {
  return error?.code === RESTJSONErrorCodes.UnknownChannel;
}

async function fetchGuildChannel(guild, id) {
  try {
    const channel = await guild.channels.fetch(id, {force: true});
    if (!channel || channel.guildId !== guild.id) throw Error('Discord không xác minh được kênh trong server này.');
    return channel;
  } catch (error) {
    if (unknownChannel(error)) return null;
    throw error;
  }
}

function definitiveCreateFailure(error) {
  return [400, 401, 403, 404].includes(error?.status);
}

async function createGuildChannelOnce(guild, {name, type, topic, parent, permissionOverwrites, reason}) {
  const client = guild.client;
  let rest = creators.get(client);
  if (!rest) {
    // A 5xx or lost response does not prove that Discord skipped the POST.
    rest = new REST({retries: 0, timeout: 12000});
    creators.set(client, rest);
  }
  return rest.setToken(client.token).post(Routes.guildChannels(guild.id), {
    body: {name, type, topic, parent_id: parent,
      permission_overwrites: permissionOverwrites.map(item => PermissionOverwrites.resolve(item, guild))},
    reason,
    signal: AbortSignal.timeout(20000)
  });
}

function overwriteValue(overwrite, flag) {
  if (overwrite?.allow.has(flag, false)) return 1;
  if (overwrite?.deny.has(flag, false)) return 0;
  return -1;
}

module.exports = {createGuildChannelOnce, definitiveCreateFailure, fetchGuildChannel, unknownChannel, overwriteValue};
