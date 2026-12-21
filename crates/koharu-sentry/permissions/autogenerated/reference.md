## Default Permission

Allows the web interface to ask whether error reports are configured and on and to send its error events to the Rust SDK.

#### This default permission set includes the following:

- `allow-envelope`
- `allow-enabled`
- `allow-configured`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`koharu-sentry:allow-configured`

</td>
<td>

Enables the configured command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`koharu-sentry:deny-configured`

</td>
<td>

Denies the configured command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`koharu-sentry:allow-enabled`

</td>
<td>

Enables the enabled command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`koharu-sentry:deny-enabled`

</td>
<td>

Denies the enabled command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`koharu-sentry:allow-envelope`

</td>
<td>

Enables the envelope command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`koharu-sentry:deny-envelope`

</td>
<td>

Denies the envelope command without any pre-configured scope.

</td>
</tr>
</table>
