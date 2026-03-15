import * as http from 'http';
import * as vscode from 'vscode';

import { saveContext, SyncRequestData } from './contextService';

let server: http.Server | undefined;

export function getServer(): http.Server | undefined {
  return server;
}

export function isServerRunning(): boolean {
  return server !== undefined;
}

export function startServer(
  outputChannel: vscode.OutputChannel,
  statusBarCallback: (isActive: boolean) => void,
): void {
  if (server) {
    outputChannel.appendLine('⚠️ Server already running.');
    return;
  }

  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders) {
    vscode.window.showErrorMessage('No workspace open.');
    outputChannel.appendLine('No workspace open.');
    return;
  }

  const config = vscode.workspace.getConfiguration('AIContextSync');
  const port = config.get<number>('port') || 3030;

  try {
    server = http.createServer((req, res) => handleRequest(req, res, outputChannel));
    server.listen(port, '127.0.0.1', () => {
      const message = `🚀 CoBridge Server running on port ${port}`;
      outputChannel.appendLine(message);
      statusBarCallback(true);
      vscode.window.showInformationMessage('CoBridge is ready!');
    });

    server.on('error', (error: Error) => {
      const message = `❌ Server Error: ${error.message}`;
      outputChannel.appendLine(message);
      vscode.window.showErrorMessage(message);
      server = undefined;
      statusBarCallback(false);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Failed to create server: ${message}`);
  }
}

export function stopServer(
  outputChannel: vscode.OutputChannel,
  statusBarCallback: (active: boolean) => void,
): void {
  if (server) {
    server.close();
    server = undefined;
    outputChannel.appendLine('🛑 Server stopped.');
    statusBarCallback(false);
    vscode.window.showInformationMessage('CoBridge Server stopped.');
  }
}

function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  outputChannel: vscode.OutputChannel,
): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'POST' && req.url === '/sync') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });

    req.on('end', async () => {
      try {
        const data = JSON.parse(body) as SyncRequestData;
        const summary = summarizePayload(data);

        outputChannel.appendLine(
          `📦 Received ${summary.messageCount} messages across ${summary.conversationCount} conversation(s) from ${summary.source}`,
        );

        await saveContext(data);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'success',
            conversations: summary.conversationCount,
            messages: summary.messageCount,
            source: summary.source,
          }),
        );

        vscode.window.showInformationMessage(
          `Successfully synced ${summary.conversationCount} conversation(s) (${summary.messageCount} messages) from ${summary.source}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine(`❌ Error processing request: ${message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', message }));
      }
    });

    return;
  }

  res.writeHead(404);
  res.end();
}

function summarizePayload(data: SyncRequestData): {
  source: string;
  conversationCount: number;
  messageCount: number;
} {
  if (Array.isArray(data)) {
    return {
      source: data[0]?.url || 'Unknown source',
      conversationCount: data.length > 0 ? 1 : 0,
      messageCount: data.length,
    };
  }

  if ('conversations' in data && Array.isArray(data.conversations)) {
    return {
      source: data.source || data.conversations[0]?.conversationUrl || 'Unknown source',
      conversationCount: data.conversations.length,
      messageCount: data.conversations.reduce(
        (sum, conversation) =>
          sum + (Array.isArray(conversation.messages) ? conversation.messages.length : 0),
        0,
      ),
    };
  }

  if (!isSingleConversationRequest(data)) {
    return {
      source: 'Unknown source',
      conversationCount: 0,
      messageCount: 0,
    };
  }

  const singleConversation = data;
  const messages = Array.isArray(singleConversation.messages) ? singleConversation.messages : [];
  const source =
    (typeof singleConversation.conversationUrl === 'string' && singleConversation.conversationUrl) ||
    (typeof singleConversation.url === 'string' && singleConversation.url) ||
    messages[0]?.url ||
    'Unknown source';

  return {
    source,
    conversationCount: messages.length > 0 ? 1 : 0,
    messageCount: messages.length,
  };
}

function isSingleConversationRequest(
  data: SyncRequestData,
): data is Extract<SyncRequestData, { messages?: unknown }> {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && !('conversations' in data);
}
