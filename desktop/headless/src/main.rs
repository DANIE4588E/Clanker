//! `clanker-host`: the device host without the desktop app.
//!
//! - On a machine you want the agent to reach (a server, a second PC without the app), it serves the
//!   device API; share folders and pair devices with the flags below.
//! - In development it also serves the local API, so the web build can run in a browser against it
//!   (`--local-port` and `--local-token` fix the address and token the page is given).
//!
//! clanker-host --data <dir> [--name <name>] [--share <folder>]... [--lan] [--port <n>] [--pair]
//!              [--local-port <n>] [--local-token <t>] [--web <dir>]
//!
//! `--web` serves the web build in <dir> (desktop/dist) as the web version. It needs a page doing the
//! work, as the desktop app's window does: one opened with `?desktop=<local port>:<token>`.

use std::path::PathBuf;

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let mut data: Option<PathBuf> = None;
    let mut name: Option<String> = None;
    let mut share: Vec<String> = vec![];
    let mut lan = false;
    let mut port: Option<u16> = None;
    let mut pair = false;
    let mut local_port = 0u16;
    let mut local_token: Option<String> = None;
    let mut web: Option<PathBuf> = None;
    while let Some(a) = args.next() {
        match a.as_str() {
            "--data" => data = args.next().map(PathBuf::from),
            "--name" => name = args.next(),
            "--share" => share.extend(args.next()),
            "--lan" => lan = true,
            "--port" => port = args.next().and_then(|p| p.parse().ok()),
            "--pair" => pair = true,
            "--local-port" => local_port = args.next().and_then(|p| p.parse().ok()).unwrap_or(0),
            "--local-token" => local_token = args.next(),
            "--web" => web = args.next().map(PathBuf::from),
            "-h" | "--help" => {
                println!("clanker-host --data <dir> [--name <name>] [--share <folder>]... [--lan] [--port <n>] [--pair] [--local-port <n>] [--local-token <t>] [--web <dir>]");
                return Ok(());
            }
            other => anyhow::bail!("Unknown argument {other}. See --help."),
        }
    }
    let data = data.unwrap_or_else(|| std::env::current_dir().unwrap().join(".clanker-host"));
    let computer = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "Clanker host".into());

    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(async move {
        let host = clanker_host::start(clanker_host::HostOptions {
            data_dir: data.clone(),
            cache_dir: data.join("cache"),
            default_name: computer,
            secret_service: "Clanker Host".into(),
            local_port,
            local_token,
        })
        .await?;
        {
            let mut st = host.shared.state.write().await;
            if let Some(n) = name {
                st.name = n;
            }
            if lan {
                st.lan_enabled = true;
            }
            if let Some(p) = port {
                st.lan_port = p;
            }
            for f in share {
                let path = std::fs::canonicalize(&f)?;
                let path = path.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
                if !st.folders.iter().any(|x| x.path == path) {
                    let label = path.rsplit('/').find(|s| !s.is_empty()).unwrap_or(&path).to_string();
                    st.folders.push(clanker_host::Folder { label, path });
                }
            }
            st.save()?;
        }
        clanker_host::restart_lan(&host.shared).await;
        if let Some(dir) = web {
            clanker_host::web::start(&host.shared, clanker_host::web::Source::Assets(clanker_host::web::folder(dir))).await;
        }
        let status = host.shared.lan_status.read().await.clone();
        println!("{}", serde_json::json!({
            "localPort": host.local_port(),
            "localToken": host.local_token(),
            "deviceId": host.device_id().await,
            "lan": status,
            "web": clanker_host::web::link(&host.shared).ok(),
        }));
        if pair {
            let link = clanker_host::pairing::make_code(&host.shared).await;
            println!("Pairing link, good for one device and ten minutes (open it on the device, or paste it in Settings → Devices → Open a link):\n{link}");
        }
        tokio::signal::ctrl_c().await?;
        anyhow::Ok(())
    })
}
