import type {
  BotProfile,
  CreateBotProfile,
  OwnerProfile,
  SaveOwnerProfile,
  UpdateBotProfile,
} from "@raphie/contracts";

export interface BotProfiles {
  list(): BotProfile[];
  read(id: string): BotProfile;
  history(id: string): BotProfile[];
  create(input: CreateBotProfile): Promise<BotProfile>;
  update(id: string, input: UpdateBotProfile): Promise<BotProfile>;
  delete(id: string, input: { name: string; revision: number }): Promise<void>;
  /** The owner, as bot `id` knows them. */
  owner(id: string): OwnerProfile;
  saveOwner(id: string, input: SaveOwnerProfile): OwnerProfile;
}
