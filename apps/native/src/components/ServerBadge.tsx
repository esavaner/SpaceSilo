import { Badge } from '@repo/shared/native';
import { useServerContext } from '@/providers/ServerProvider';

export const ServerBadge = ({ serverId }: { serverId: string }) => {
  const { servers } = useServerContext();
  if (servers.length <= 1) {
    return null;
  }
  const server = servers.find((connection) => connection.id === serverId);
  if (!server) {
    return null;
  }
  return <Badge>{server.label}</Badge>;
};
