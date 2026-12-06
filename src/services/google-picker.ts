export interface PickedDriveFolder {
  id: string;
  name: string;
}

export interface PickedDriveFile {
  id: string;
  name: string;
}

interface PickerWindow {
  gapi?: {
    load(name: string, callback: () => void): void;
  };
  google?: NonNullable<Window["google"]> & { picker?: Record<string, any> };
}

let pickerApiPromise: Promise<Record<string, any>> | null = null;

function loadPickerApi(): Promise<Record<string, any>> {
  const browser = window as unknown as PickerWindow;
  if (browser.google?.picker) return Promise.resolve(browser.google.picker);
  if (pickerApiPromise) return pickerApiPromise;

  pickerApiPromise = new Promise<Record<string, any>>((resolve, reject) => {
    const initializePicker = () => {
      if (!browser.gapi) {
        reject(new Error("A biblioteca Google API não ficou disponível."));
        return;
      }
      browser.gapi.load("picker", () => {
        const picker = browser.google?.picker;
        if (picker) resolve(picker);
        else reject(new Error("A biblioteca Google Picker não ficou disponível."));
      });
    };

    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = initializePicker;
    script.onerror = () => reject(new Error("Não foi possível carregar o Google Picker."));
    document.head.append(script);
  }).catch((error) => {
    pickerApiPromise = null;
    throw error;
  });

  return pickerApiPromise!;
}

/** Lets each Drive account grant the app access to its selected group folder. */
export async function pickDriveFolder(
  accessToken: string,
  apiKey: string,
  projectNumber: string
): Promise<PickedDriveFolder | null> {
  const picker = await loadPickerApi();
  const folders = new picker.DocsView(picker.ViewId.FOLDERS);
  folders
    .setSelectFolderEnabled(true)
    .setIncludeFolders(true)
    .setMode(picker.DocsViewMode.LIST)
    .setMimeTypes("application/vnd.google-apps.folder");

  return new Promise((resolve, reject) => {
    const instance = new picker.PickerBuilder()
      .addView(folders)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setAppId(projectNumber)
      .setLocale("pt-BR")
      .setCallback((data: Record<string, any>) => {
        if (data[picker.Response.ACTION] === picker.Action.CANCEL) {
          resolve(null);
          return;
        }
        if (data[picker.Response.ACTION] !== picker.Action.PICKED) return;

        const document = data[picker.Response.DOCUMENTS]?.[0];
        const id = document?.[picker.Document.ID];
        const name = document?.[picker.Document.NAME];
        if (!id || !name) {
          reject(new Error("O Google Picker não devolveu uma pasta válida."));
          return;
        }
        resolve({ id: String(id), name: String(name) });
      })
      .build();
    instance.setVisible(true);
  });
}

/** Lets an administrator import a JSON question pack selected from Drive. */
export async function pickDriveQuestionPack(
  accessToken: string,
  apiKey: string,
  projectNumber: string
): Promise<PickedDriveFile | null> {
  const picker = await loadPickerApi();
  const jsonFiles = new picker.DocsView(picker.ViewId.DOCS);
  jsonFiles
    .setMimeTypes("application/json")
    .setMode(picker.DocsViewMode.LIST);

  return new Promise((resolve, reject) => {
    const instance = new picker.PickerBuilder()
      .addView(jsonFiles)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setAppId(projectNumber)
      .setLocale("pt-BR")
      .setCallback((data: Record<string, any>) => {
        if (data[picker.Response.ACTION] === picker.Action.CANCEL) {
          resolve(null);
          return;
        }
        if (data[picker.Response.ACTION] !== picker.Action.PICKED) return;

        const document = data[picker.Response.DOCUMENTS]?.[0];
        const id = document?.[picker.Document.ID];
        const name = document?.[picker.Document.NAME];
        if (!id || !name || !String(name).toLowerCase().endsWith(".json")) {
          reject(new Error("Escolhe um ficheiro JSON de perguntas."));
          return;
        }
        resolve({ id: String(id), name: String(name) });
      })
      .build();
    instance.setVisible(true);
  });
}
