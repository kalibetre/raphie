//! Settings → Account: which paired runtimes the signed-in runtime's bots
//! may hand tasks to, and which runtimes may hand tasks to its bots.
//!
//! Mirrors `apps/web/src/domains/settings/presentation/handoff-links.tsx`.
//! The web host turns a link on for its browsers; this app asks both
//! runtimes itself, and only when it reaches the signed-in runtime on this
//! machine, since the link uses the address it knows the other one by.

use raphie_core::handoff_links::{LINK_FROM_HOME, grant_status, link_rows, link_status};
use rune::{El, text};

use super::parts::{group, setting};
use crate::format::{self, now_ms};
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::widgets::{Kind, Size, button, pressable, switch};

/// The group, or `None` when there is nothing to show: no paired runtime
/// and no grant.
pub fn handoff_links(s: &Ui, t: &Theme) -> Option<El> {
    let runtimes = s.model.paired_runtimes.as_deref().unwrap_or_default();
    let loaded = s.model.handoff_links.as_ref();
    let links = loaded.map_or(&[][..], |links| &links.links[..]);
    let grants = loaded.map_or(&[][..], |links| &links.grants[..]);
    let rows = link_rows(runtimes, links);
    if rows.is_empty() && grants.is_empty() {
        return None;
    }
    let from_here = s.model.links_from_here();
    let mut items = Vec::new();
    for row in &rows {
        let runtime = row.runtime;
        let on = row.link.is_some();
        let busy = s.model.setting_handoff_link.as_deref() == Some(runtime.id.as_str());
        let enabled = from_here && !busy && loaded.is_some() && (on || runtime.paired);
        let description = if from_here {
            link_status(row)
        } else {
            LINK_FROM_HOME.to_owned()
        };
        let id = runtime.id.clone();
        items.push(
            setting(
                t,
                None,
                &format!("Hand tasks to {}", runtime.name),
                &description,
                Some(pressable(
                    switch(
                        t,
                        on,
                        &format!("Let your bots here hand tasks to {}’s bots", runtime.name),
                    )
                    .key(format!("rd-handoff-link-{}-switch", runtime.id)),
                    enabled,
                    move |s: &mut Ui| s.set_handoff_link(&id, !on),
                )),
            )
            .key(format!("rd-handoff-link-{}", runtime.id)),
        );
    }
    let now = now_ms();
    for grant in grants {
        let id = grant.id.clone();
        items.push(
            setting(
                t,
                None,
                &format!("{} hands tasks here", grant.runtime.name),
                &grant_status(grant, now, format::date_time),
                Some(pressable(
                    button(t, Kind::Outline, Size::Regular, None, "Remove")
                        .key(format!("rd-handoff-grant-{}-remove", grant.id))
                        .label(format!("Stop {} handing tasks here", grant.runtime.name)),
                    s.model.revoking_grant.is_none(),
                    move |s: &mut Ui| s.revoke_handoff_grant(&id),
                )),
            )
            .key(format!("rd-handoff-grant-{}", grant.id)),
        );
    }
    if let Some(error) = &s.model.handoff_links_error {
        items.push(
            text(error.clone())
                .key("rd-handoff-links-error")
                .role("alert")
                .font(font(12.25, 400.0))
                .color(t.error)
                .wrap()
                .w_full()
                .padding(14.0),
        );
    }
    Some(group(
        t,
        "Handoffs between runtimes",
        "Let your bots here hand tasks to a paired runtime’s bots. The task runs there, and only the brief and the reply cross. Turn it on from the other runtime too for the other direction.",
        items,
    ))
}
