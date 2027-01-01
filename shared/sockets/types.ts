export interface SocketEvent<T extends string, P> {
  type: T;
  payload: P;
}

export type SocketAck =
| { success: true; recovered?: true; privateNotes?: string[] }
| { success: false; error: string;};