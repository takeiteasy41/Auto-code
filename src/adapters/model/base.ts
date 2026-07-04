export type ModelMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export interface ModelClient {
  complete(messages: ModelMessage[]): Promise<string>;
}

