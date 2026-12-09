// 핫딜 레이더 메뉴바 앱. 창 없이 트레이 아이콘만 띄운다.
// 메뉴 내용과 켜기/끄기 판단은 `node dist/service-cli.js tray|start|stop|install` 이 정하고(테스트는 TS 쪽),
// 여기서는 그 JSON 을 메뉴로 그리고 누른 항목을 명령으로 돌려보내기만 한다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{process::Command, thread, time::Duration};

use serde::Deserialize;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, RunEvent, Wry,
};

// 빌드할 때 pnpm app:build 가 넣는다. node 를 nvm 으로 바꾸면 앱을 다시 빌드한다.
const DIR: &str = env!("HOTDEAL_DIR");
const NODE: &str = env!("HOTDEAL_NODE");
const TRAY_ID: &str = "main";
const REFRESH: Duration = Duration::from_secs(30);

#[derive(Deserialize, Default)]
struct Item {
    label: Option<String>,
    action: Option<String>,
    url: Option<String>,
    enabled: Option<bool>,
    separator: Option<bool>,
}

#[derive(Deserialize)]
struct TrayMenu {
    title: String,
    items: Vec<Item>,
}

fn cli(args: &[&str]) -> Result<String, String> {
    let out = Command::new(NODE)
        .arg("dist/service-cli.js")
        .args(args)
        .current_dir(DIR)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).into_owned())
    }
}

fn load() -> TrayMenu {
    match cli(&["tray"]).and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string())) {
        Ok(menu) => menu,
        Err(_) => TrayMenu {
            title: "핫딜 레이더: 상태를 읽지 못함".into(),
            items: vec![
                Item { label: Some("핫딜 레이더: 상태를 읽지 못함 (node·폴더 경로 확인)".into()), enabled: Some(false), ..Default::default() },
                Item { label: Some("앱 종료".into()), action: Some("quit".into()), ..Default::default() },
            ],
        },
    }
}

fn build_menu(app: &AppHandle, items: &[Item]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    for (i, item) in items.iter().enumerate() {
        // id 에 할 일을 담는다. 위치 번호를 쓰면 메뉴를 연 채 새로고침될 때 다른 항목이 실행된다.
        let id = match (&item.action, &item.url) {
            (Some(action), _) => format!("a:{action}"),
            (None, Some(url)) => format!("u:{url}"),
            _ => format!("n:{i}"),
        };
        if item.separator == Some(true) {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            continue;
        }
        let label = item.label.clone().unwrap_or_default();
        let enabled = item.enabled != Some(false);
        menu.append(&MenuItem::with_id(app, id, label, enabled, None::<&str>)?)?;
    }
    Ok(menu)
}

fn refresh(app: &AppHandle) {
    let data = load();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id(TRAY_ID) else { return };
        if let Ok(menu) = build_menu(&handle, &data.items) {
            let _ = tray.set_menu(Some(menu));
        }
        let _ = tray.set_tooltip(Some(&data.title));
    });
}

fn on_click(app: &AppHandle, id: &str) {
    if let Some(url) = id.strip_prefix("u:") {
        if url.starts_with("http://") || url.starts_with("https://") {
            let _ = Command::new("open").arg(url).spawn();
        }
        return;
    }
    match id.strip_prefix("a:") {
        Some("quit") => app.exit(0), // 수집 서비스는 launchd 가 돌리므로 그대로 둔다
        Some(action @ ("start" | "stop" | "install")) => {
            let action = action.to_string();
            let app = app.clone();
            thread::spawn(move || {
                if let Err(error) = cli(&[action.as_str()]) {
                    eprintln!("{action} 실패: {error}");
                }
                refresh(&app);
            });
        }
        _ => {}
    }
}

fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            TrayIconBuilder::with_id(TRAY_ID)
                .icon_templated(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .menu(&Menu::new(app.handle())?)
                .on_menu_event(|app, event| on_click(app, event.id().as_ref()))
                .build(app)?;
            let handle = app.handle().clone();
            thread::spawn(move || loop {
                refresh(&handle);
                thread::sleep(REFRESH);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("메뉴바 앱을 시작하지 못했습니다");
    app.run(|_, event| {
        // 창이 없어도 트레이로 계속 떠 있어야 한다. 메뉴의 "앱 종료"(exit 코드 있음)만 끝낸다.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
        }
    });
}
