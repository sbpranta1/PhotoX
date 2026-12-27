import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import 'albums_controller.dart';

/// Who an album is shared with. Owners add people, change roles and remove
/// them; everyone else sees the list.
Future<void> showAlbumMembers(BuildContext context, Album album) => showModalBottomSheet<void>(
  context: context,
  useRootNavigator: true,
  useSafeArea: true,
  isScrollControlled: true,
  showDragHandle: true,
  builder: (_) => AlbumMembersSheet(album: album),
);

const roleLabels = {'viewer': 'Can view', 'contributor': 'Can add photos'};

class AlbumMembersSheet extends ConsumerStatefulWidget {
  const AlbumMembersSheet({super.key, required this.album});
  final Album album;

  @override
  ConsumerState<AlbumMembersSheet> createState() => _AlbumMembersSheetState();
}

class _AlbumMembersSheetState extends ConsumerState<AlbumMembersSheet> {
  List<AlbumMember>? _members;
  String? _error;
  bool _busy = false;

  bool get _owner => widget.album.role == 'owner';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final m = await ref.read(apiProvider).getAlbumsByIdMembers(widget.album.id);
      if (mounted) setState(() => _members = m);
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    }
  }

  Future<void> _apply(Future<List<AlbumMember>> Function() op) async {
    setState(() => _busy = true);
    try {
      final m = await op();
      if (!mounted) return;
      setState(() => _members = m);
      // memberCount drives the shared marker on the album card.
      ref.read(albumsProvider.notifier).reload(widget.album.id).ignore();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final api = ref.read(apiProvider);
    final me = ref.read(authProvider).value?.user?.id;
    final have = {for (final m in _members ?? const <AlbumMember>[]) m.userId, ?me, widget.album.ownerId};
    final pick = await showDialog<(List<String>, String)>(
      context: context,
      builder: (_) => _PeoplePicker(
        load: () async => [
          for (final u in await api.getUsersDirectory())
            if (!have.contains(u.id)) u,
        ],
      ),
    );
    if (pick == null || pick.$1.isEmpty) return;
    await _apply(
      () => api.postAlbumsByIdMembers(
        widget.album.id,
        body: AddMembersRequest(userIds: pick.$1, role: pick.$2),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final api = ref.read(apiProvider);
    final members = _members;
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Px.s5, 0, Px.s5, Px.s2),
            child: Row(
              children: [
                Expanded(
                  child: Text('Shared with', style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
                ),
                if (_busy) const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2)),
              ],
            ),
          ),
          ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
            leading: _Initials(name: widget.album.ownerName),
            title: Text(widget.album.ownerName),
            subtitle: const Text('Owner'),
          ),
          if (_error != null)
            ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
              leading: Icon(Icons.cloud_off_rounded, color: scheme.error),
              title: Text(_error!),
            )
          else if (members == null)
            const Padding(
              padding: EdgeInsets.all(Px.s6),
              child: Center(child: CircularProgressIndicator()),
            )
          else
            Flexible(
              child: ListView(
                shrinkWrap: true,
                children: [
                  for (final m in members)
                    ListTile(
                      contentPadding: const EdgeInsets.only(left: Px.s5, right: Px.s2),
                      leading: _Initials(name: m.name),
                      title: Text(m.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(_owner ? m.email : roleLabels[m.role] ?? m.role, maxLines: 1, overflow: TextOverflow.ellipsis),
                      trailing: !_owner
                          ? null
                          : PopupMenuButton<String>(
                              tooltip: 'Change access',
                              enabled: !_busy,
                              onSelected: (v) => _apply(
                                () => v == 'remove'
                                    ? api.deleteAlbumsByIdMembersByUserId(widget.album.id, m.userId)
                                    : api.patchAlbumsByIdMembersByUserId(widget.album.id, m.userId, body: PatchAlbumsByIdMembersByUserIdBody(role: v)),
                              ),
                              itemBuilder: (_) => [
                                for (final e in roleLabels.entries) CheckedPopupMenuItem(value: e.key, checked: m.role == e.key, child: Text(e.value)),
                                const PopupMenuDivider(),
                                const PopupMenuItem(value: 'remove', child: Text('Remove')),
                              ],
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: Px.s3, vertical: Px.s2),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(roleLabels[m.role] ?? m.role, style: t.labelLarge),
                                    const Icon(Icons.arrow_drop_down_rounded),
                                  ],
                                ),
                              ),
                            ),
                    ),
                  if (members.isEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(Px.s5, Px.s2, Px.s5, Px.s2),
                      child: Text(
                        _owner ? 'Only you can see this album. Add people to share it.' : 'Nobody else yet.',
                        style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
                      ),
                    ),
                ],
              ),
            ),
          if (_owner)
            Padding(
              padding: const EdgeInsets.fromLTRB(Px.s5, Px.s3, Px.s5, Px.s5),
              child: FilledButton.tonalIcon(
                onPressed: _busy || members == null ? null : _add,
                icon: const Icon(Icons.person_add_alt_1_rounded),
                label: const Text('Add people'),
              ),
            )
          else
            const SizedBox(height: Px.s5),
        ],
      ),
    );
  }
}

class _Initials extends StatelessWidget {
  const _Initials({required this.name});
  final String name;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final parts = name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).take(2);
    final s = parts.isEmpty ? '?' : parts.map((p) => p.characters.first.toUpperCase()).join();
    return CircleAvatar(
      backgroundColor: scheme.secondaryContainer,
      child: Text(
        s,
        style: TextStyle(color: scheme.onSecondaryContainer, fontWeight: FontWeight.w700),
      ),
    );
  }
}

/// Picks people from the server directory and the access they get.
class _PeoplePicker extends StatefulWidget {
  const _PeoplePicker({required this.load});
  final Future<List<DirectoryUser>> Function() load;

  @override
  State<_PeoplePicker> createState() => _PeoplePickerState();
}

class _PeoplePickerState extends State<_PeoplePicker> {
  late final Future<List<DirectoryUser>> _users = widget.load();
  final _pick = <String>{};
  String _role = 'viewer';

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return AlertDialog(
      title: const Text('Add people'),
      contentPadding: const EdgeInsets.fromLTRB(0, Px.s4, 0, 0),
      content: SizedBox(
        width: 380,
        child: FutureBuilder<List<DirectoryUser>>(
          future: _users,
          builder: (context, snap) {
            if (snap.hasError) {
              return Padding(padding: const EdgeInsets.all(Px.s5), child: Text(ApiError.from(snap.error!).message));
            }
            final users = snap.data;
            if (users == null) return const SizedBox(height: 120, child: Center(child: CircularProgressIndicator()));
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Px.s5),
                  child: SegmentedButton<String>(
                    segments: [for (final e in roleLabels.entries) ButtonSegment(value: e.key, label: Text(e.value))],
                    selected: {_role},
                    showSelectedIcon: false,
                    onSelectionChanged: (s) => setState(() => _role = s.first),
                  ),
                ),
                const SizedBox(height: Px.s2),
                if (users.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(Px.s5),
                    child: Text('Everyone on this server already has access.', style: TextStyle(color: scheme.onSurfaceVariant)),
                  )
                else
                  Flexible(
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        for (final u in users)
                          CheckboxListTile(
                            value: _pick.contains(u.id),
                            onChanged: (v) => setState(() => v == true ? _pick.add(u.id) : _pick.remove(u.id)),
                            title: Text(u.name),
                            subtitle: Text(u.email),
                          ),
                      ],
                    ),
                  ),
              ],
            );
          },
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: _pick.isEmpty ? null : () => Navigator.pop(context, (_pick.toList(), _role)), child: const Text('Add')),
      ],
    );
  }
}
