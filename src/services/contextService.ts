import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { appendToGitignore, ensureDirectory, saveBase64AsPng, updateRulesFile } from '../utils';

export interface MessageData {
  url: string;
  className: string;
  text: string;
  images?: string[] | null;
  is_ai_likely: boolean;
  is_user_likely: boolean;
  rect?: {
    top: number;
    left: number;
    width: number;
  } | null;
}

export interface ConversationSyncData {
  conversationId: string;
  conversationTitle: string;
  conversationUrl: string;
  capturedAt: string;
  messageCount?: number;
  messages: MessageData[];
  fileStem?: string;
  fileName?: string;
}

export interface ContextSyncPayload {
  mode: string;
  formatVersion: number;
  source: string;
  capturedAt: string;
  currentConversationId: string | null;
  conversationCount: number;
  conversations: ConversationSyncData[];
}

export type SyncRequestData =
  | MessageData[]
  | ContextSyncPayload
  | {
      conversationId?: string;
      conversationTitle?: string;
      conversationUrl?: string;
      title?: string;
      url?: string;
      capturedAt?: string;
      messages?: MessageData[];
    };

export async function saveContext(data: SyncRequestData): Promise<void> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders) {
    vscode.window.showErrorMessage('No workspace open.');
    return;
  }

  const rootPath = workspaceFolders[0].uri.fsPath;
  const cobridgePath = path.join(rootPath, '.cobridge');
  const githubPath = path.join(rootPath, '.github');
  const traeRulesPath = path.join(rootPath, '.traerules');
  const cursorRulesPath = path.join(rootPath, '.cursorrules');
  const gitignorePath = path.join(rootPath, '.gitignore');
  const imagesPath = path.join(cobridgePath, 'images');
  const historyPath = path.join(cobridgePath, 'history');
  const conversationsPath = path.join(cobridgePath, 'conversations');
  const conversationImagesPath = path.join(conversationsPath, 'images');
  const contextPath = path.join(cobridgePath, 'AI_CONTEXT.md');
  const copilotRulesPath = path.join(githubPath, 'copilot-instructions.md');

  ensureDirectory(cobridgePath);
  ensureDirectory(githubPath);
  ensureDirectory(historyPath);

  const payload = normalizeSyncPayload(data);
  assignConversationFileMetadata(payload.conversations);

  resetDirectory(imagesPath);
  resetDirectory(conversationsPath);
  ensureDirectory(conversationImagesPath);

  const sessionPath = createHistorySessionPath(historyPath);
  const sessionImagesPath = path.join(sessionPath, 'images');
  const sessionConversationsPath = path.join(sessionPath, 'conversations');
  const sessionConversationImagesPath = path.join(sessionConversationsPath, 'images');
  const sessionContextPath = path.join(sessionPath, 'AI_CONTEXT.md');

  ensureDirectory(sessionPath);
  ensureDirectory(sessionImagesPath);
  ensureDirectory(sessionConversationsPath);
  ensureDirectory(sessionConversationImagesPath);

  const latestContextMd = writeAggregateContext(payload, imagesPath, './images', './conversations');
  const snapshotContextMd = writeAggregateContext(
    payload,
    sessionImagesPath,
    './images',
    './conversations',
  );

  fs.writeFileSync(contextPath, latestContextMd, 'utf8');
  fs.writeFileSync(sessionContextPath, snapshotContextMd, 'utf8');

  writeConversationFiles(payload.conversations, conversationsPath, conversationImagesPath);
  writeConversationFiles(
    payload.conversations,
    sessionConversationsPath,
    sessionConversationImagesPath,
  );

  updateAllRulesFile(traeRulesPath, cursorRulesPath, copilotRulesPath);
  updateGitignore(gitignorePath);
}

function normalizeSyncPayload(data: SyncRequestData): ContextSyncPayload {
  const now = new Date().toISOString();

  if (Array.isArray(data)) {
    return {
      mode: 'single-conversation',
      formatVersion: 1,
      source: data[0]?.url || 'unknown',
      capturedAt: now,
      currentConversationId: null,
      conversationCount: data.length > 0 ? 1 : 0,
      conversations:
        data.length > 0
          ? [
              {
                conversationId: '',
                conversationTitle: 'Latest synced conversation',
                conversationUrl: '',
                capturedAt: now,
                messageCount: data.length,
                messages: normalizeMessages(data),
              },
            ]
          : [],
    };
  }

  if (isContextSyncPayload(data)) {
    const conversations = data.conversations
      .map((conversation) => normalizeConversation(conversation, data.capturedAt || now))
      .filter((conversation): conversation is ConversationSyncData => conversation !== null);

    return {
      mode: data.mode || 'single-conversation',
      formatVersion: data.formatVersion || 1,
      source: data.source || conversations[0]?.messages[0]?.url || 'unknown',
      capturedAt: data.capturedAt || now,
      currentConversationId: data.currentConversationId || null,
      conversationCount: conversations.length,
      conversations,
    };
  }

  const fallbackConversation = normalizeConversation(data, now);
  const conversations = fallbackConversation ? [fallbackConversation] : [];

  return {
    mode: 'single-conversation',
    formatVersion: 1,
    source: conversations[0]?.messages[0]?.url || 'unknown',
    capturedAt: now,
    currentConversationId: conversations[0]?.conversationId || null,
    conversationCount: conversations.length,
    conversations,
  };
}

function isContextSyncPayload(value: SyncRequestData): value is ContextSyncPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    'conversations' in value &&
    Array.isArray(value.conversations)
  );
}

function normalizeConversation(
  value: {
    conversationId?: string;
    conversationTitle?: string;
    conversationUrl?: string;
    title?: string;
    url?: string;
    capturedAt?: string;
    messageCount?: number;
    messages?: MessageData[];
  },
  fallbackCapturedAt: string,
): ConversationSyncData | null {
  const messages = normalizeMessages(value.messages);
  const conversationId = typeof value.conversationId === 'string' ? value.conversationId : '';
  const conversationTitle =
    typeof value.conversationTitle === 'string'
      ? value.conversationTitle
      : typeof value.title === 'string'
        ? value.title
        : '';
  const conversationUrl =
    typeof value.conversationUrl === 'string'
      ? value.conversationUrl
      : typeof value.url === 'string'
        ? value.url
        : '';
  const capturedAt =
    typeof value.capturedAt === 'string' && value.capturedAt.trim()
      ? value.capturedAt
      : fallbackCapturedAt;

  if (!conversationId && !conversationTitle && !conversationUrl && messages.length === 0) {
    return null;
  }

  return {
    conversationId,
    conversationTitle,
    conversationUrl,
    capturedAt,
    messageCount: messages.length,
    messages,
  };
}

function normalizeMessages(messages: MessageData[] | undefined): MessageData[] {
  if (!Array.isArray(messages)) {
    return [];
  }

  return messages
    .map((message) => ({
      url: typeof message.url === 'string' ? message.url : '',
      className: typeof message.className === 'string' ? message.className : '',
      text: typeof message.text === 'string' ? message.text : '',
      images: Array.isArray(message.images)
        ? message.images.filter(
            (image): image is string => typeof image === 'string' && image.trim().length > 0,
          )
        : [],
      is_ai_likely: Boolean(message.is_ai_likely),
      is_user_likely: Boolean(message.is_user_likely),
      rect: message.rect || null,
    }))
    .filter((message) => message.text.trim().length > 0 || (message.images?.length || 0) > 0);
}

function assignConversationFileMetadata(conversations: ConversationSyncData[]): void {
  const usedStems = new Set<string>();

  conversations.forEach((conversation, index) => {
    const prefix = String(index + 1).padStart(3, '0');
    const titlePart = sanitizeFilePart(conversation.conversationTitle);
    const idPart = sanitizeFilePart(conversation.conversationId).slice(0, 24);
    const base = titlePart || idPart || `conversation-${index + 1}`;
    let fileStem = `${prefix}-${base}`;

    if (idPart && !fileStem.includes(idPart)) {
      fileStem = `${fileStem}-${idPart}`;
    }

    fileStem = fileStem.slice(0, 120);

    let uniqueStem = fileStem;
    let suffix = 1;
    while (usedStems.has(uniqueStem)) {
      uniqueStem = `${fileStem}-${suffix}`;
      suffix += 1;
    }

    usedStems.add(uniqueStem);
    conversation.fileStem = uniqueStem;
    conversation.fileName = `${uniqueStem}.md`;
  });
}

function writeAggregateContext(
  payload: ContextSyncPayload,
  imagesPath: string,
  imageRelativePath: string,
  conversationRelativePath: string,
): string {
  const totalMessages = payload.conversations.reduce(
    (sum, conversation) => sum + conversation.messages.length,
    0,
  );

  let contextMd = `# AI Context Sync (${new Date().toLocaleString()})\n\n`;
  contextMd += `- Sync mode: ${payload.mode}\n`;
  contextMd += `- Source: ${payload.source || 'unknown'}\n`;
  contextMd += `- Conversations: ${payload.conversations.length}\n`;
  contextMd += `- Messages: ${totalMessages}\n`;
  if (payload.capturedAt) {
    contextMd += `- Captured at: ${payload.capturedAt}\n`;
  }
  contextMd += '\n';

  if (payload.conversations.length === 0) {
    contextMd += '_No conversations captured._\n';
    return contextMd;
  }

  contextMd += '## Conversations\n\n';
  payload.conversations.forEach((conversation, index) => {
    const relativeFile = `${conversationRelativePath}/${conversation.fileName}`;
    contextMd += `${index + 1}. [${getConversationTitle(conversation, index)}](${relativeFile}) (${conversation.messages.length} messages)\n`;
  });

  contextMd += '\n---\n\n';

  payload.conversations.forEach((conversation, index) => {
    contextMd += renderConversationSection(conversation, index, {
      headingLevel: 2,
      imagesPath,
      imageRelativePath,
      imageNamePrefix: conversation.fileStem || `conversation-${index + 1}`,
    });

    if (index < payload.conversations.length - 1) {
      contextMd += '\n---\n\n';
    }
  });

  return contextMd;
}

function writeConversationFiles(
  conversations: ConversationSyncData[],
  conversationsPath: string,
  conversationImagesPath: string,
): void {
  conversations.forEach((conversation, index) => {
    const imagesDir = path.join(conversationImagesPath, conversation.fileStem || '');
    const imageRelativePath = `./images/${conversation.fileStem}`;
    const filePath = path.join(conversationsPath, conversation.fileName || `conversation-${index + 1}.md`);

    ensureDirectory(imagesDir);

    const content = renderConversationSection(conversation, index, {
      headingLevel: 1,
      imagesPath: imagesDir,
      imageRelativePath,
      imageNamePrefix: conversation.fileStem || `conversation-${index + 1}`,
    });

    fs.writeFileSync(filePath, content, 'utf8');
  });
}

function renderConversationSection(
  conversation: ConversationSyncData,
  index: number,
  options: {
    headingLevel: number;
    imagesPath: string;
    imageRelativePath: string;
    imageNamePrefix: string;
  },
): string {
  let contextMd = `${'#'.repeat(options.headingLevel)} Conversation ${index + 1}: ${getConversationTitle(conversation, index)}\n\n`;

  if (conversation.conversationId) {
    contextMd += `- Conversation ID: \`${conversation.conversationId}\`\n`;
  }
  if (conversation.conversationUrl) {
    contextMd += `- Source: ${conversation.conversationUrl}\n`;
  }
  contextMd += `- Messages: ${conversation.messages.length}\n`;
  if (conversation.capturedAt) {
    contextMd += `- Captured at: ${conversation.capturedAt}\n`;
  }
  contextMd += '\n';

  contextMd += renderMessages(
    conversation.messages,
    options.imagesPath,
    options.imageRelativePath,
    options.imageNamePrefix,
  );

  return contextMd;
}

function renderMessages(
  messages: MessageData[],
  imagesPath: string,
  imageRelativePath: string,
  imageNamePrefix: string,
): string {
  if (messages.length === 0) {
    return '_No messages captured._\n';
  }

  let contextMd = '';

  messages.forEach((message, messageIndex) => {
    let imageIndex = 0;
    contextMd += `### Message ${messageIndex + 1} · ${getRoleLabel(message)}\n\n`;

    if (message.images) {
      for (const image of message.images) {
        imageIndex += 1;
        const imageName = `${imageNamePrefix}_img_${messageIndex + 1}_${imageIndex}.png`;
        const imageFullPath = path.join(imagesPath, imageName);
        saveBase64AsPng(image, imageFullPath);
        contextMd += `![${imageName}](${imageRelativePath}/${imageName})\n\n`;
      }
    }

    if (message.text && message.text.trim()) {
      contextMd += `${message.text}\n\n`;
    }

    contextMd += '---\n\n';
  });

  return contextMd;
}

function getRoleLabel(message: MessageData): string {
  if (message.is_user_likely) {
    return 'User';
  }
  if (message.is_ai_likely) {
    return 'AI';
  }
  return 'Unknown';
}

function getConversationTitle(conversation: ConversationSyncData, index: number): string {
  return conversation.conversationTitle.trim() || conversation.conversationId.trim() || `Conversation ${index + 1}`;
}

function sanitizeFilePart(value: string): string {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .trim();
}

function resetDirectory(directoryPath: string): void {
  if (fs.existsSync(directoryPath)) {
    fs.rmSync(directoryPath, { recursive: true, force: true });
  }
  ensureDirectory(directoryPath);
}

function createHistorySessionPath(historyPath: string): string {
  const date = new Date();
  const stamp = `${date.getFullYear()}${padNumber(date.getMonth() + 1)}${padNumber(date.getDate())}-${padNumber(date.getHours())}${padNumber(date.getMinutes())}${padNumber(date.getSeconds())}`;
  let suffix = 0;
  let sessionPath = path.join(historyPath, stamp);

  while (fs.existsSync(sessionPath)) {
    suffix += 1;
    sessionPath = path.join(historyPath, `${stamp}-${suffix}`);
  }

  return sessionPath;
}

function padNumber(value: number): string {
  return value.toString().padStart(2, '0');
}

function updateAllRulesFile(
  traeRulesPath: string,
  cursorRulesPath: string,
  copilotRulesPath: string,
): void {
  updateRulesFile(
    traeRulesPath,
    '# Trae Rules\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
    'AI_CONTEXT.md',
    '\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
  );
  updateRulesFile(
    cursorRulesPath,
    '# Cursor Rules\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
    'AI_CONTEXT.md',
    '\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
  );
  updateRulesFile(
    copilotRulesPath,
    '# Copilot Instructions\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
    'AI_CONTEXT.md',
    '\nAlways refer to the historical context when answering：.cobridge/AI_CONTEXT.md\n',
  );
}

function updateGitignore(gitignorePath: string): void {
  appendToGitignore(gitignorePath, '.cobridge', 'AI Context');
  appendToGitignore(gitignorePath, '.traerules', '.traerules');
  appendToGitignore(gitignorePath, '.cursorrules', '.cursorrules');
  appendToGitignore(
    gitignorePath,
    '.github/copilot-instructions.md',
    'GitHub Copilot Instructions',
  );
}

export async function clearContext(outputChannel: vscode.OutputChannel): Promise<void> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders) {
    vscode.window.showErrorMessage('No workspace open.');
    return;
  }

  const root = workspaceFolders[0].uri.fsPath;
  const cobridgePath = path.join(root, '.cobridge');
  const filePath = path.join(cobridgePath, 'AI_CONTEXT.md');

  try {
    if (!fs.existsSync(cobridgePath)) {
      vscode.window.showInformationMessage('No context file to clear.');
      return;
    }

    resetDirectory(path.join(cobridgePath, 'images'));
    resetDirectory(path.join(cobridgePath, 'conversations'));
    fs.writeFileSync(filePath, '# AI Context Sync \n\n', 'utf8');
    outputChannel.appendLine('🗑️ Context file cleared.');
    vscode.window.showInformationMessage('AI Context file has been cleared.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Failed to clear context file: ${message}`);
  }
}

export function openContextFile(): void {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders) {
    vscode.window.showErrorMessage('No workspace open.');
    return;
  }

  const root = workspaceFolders[0].uri.fsPath;
  const filePath = path.join(root, '.cobridge', 'AI_CONTEXT.md');

  if (fs.existsSync(filePath)) {
    vscode.window.showTextDocument(vscode.Uri.file(filePath));
  } else {
    vscode.window.showErrorMessage('No context file found yet.');
  }
}
